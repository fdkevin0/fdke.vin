import { z } from "zod";
import {
	type ApiScope,
	apiScopeSchema,
	hasRequiredScope,
	isApiScope,
} from "@/lib/api/tokens/scopes";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";
import { requireCloudflareEnv, runInBackground } from "@/lib/cloudflare-runtime";
import { base64Url, sha256Hex } from "@/lib/crypto";

const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;

const TOKEN_COLUMNS = `id, owner_uid AS ownerUid, owner_email AS ownerEmail, name,
	token_prefix AS prefix, scopes, expires_at AS expiresAt, last_used_at AS lastUsedAt,
	revoked_at AS revokedAt, created_at AS createdAt, updated_at AS updatedAt,
	rotated_from_token_id AS rotatedFromTokenId`;

const INSERT_TOKEN_SQL = `INSERT INTO api_tokens (
	id, owner_uid, owner_email, name, token_prefix, token_hash, scopes, expires_at,
	last_used_at, revoked_at, created_at, updated_at, rotated_from_token_id
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?) RETURNING ${TOKEN_COLUMNS}`;

export interface StoredApiToken {
	id: string;
	ownerUid: string;
	ownerEmail: string;
	name: string;
	prefix: string;
	scopes: ApiScope[];
	expiresAt: string | null;
	lastUsedAt: string | null;
	revokedAt: string | null;
	createdAt: string;
	updatedAt: string;
	rotatedFromTokenId: string | null;
}

export interface CreatedApiToken {
	token: StoredApiToken;
	secret: string;
}

export interface VerifiedApiToken {
	token: StoredApiToken;
	owner: CloudflareAccessUser;
}

type TokenRow = Omit<StoredApiToken, "scopes"> & { scopes: string };

export const tokenWriteSchema = z.object({
	name: z.string("Token name is required").trim().min(1, "Token name is required"),
	scopes: z
		.array(apiScopeSchema, "At least one scope is required")
		.min(1, "At least one scope is required")
		.transform((scopes) => [...new Set(scopes)]),
	expiresAt: z
		.union([z.string(), z.null()])
		.optional()
		.transform((value, context) => {
			if (!value) return null;
			const date = new Date(value);
			if (!Number.isNaN(date.getTime())) return date.toISOString();
			context.addIssue({ code: "custom", message: "Invalid expiresAt value" });
			return z.NEVER;
		}),
});

export type TokenWriteInput = z.output<typeof tokenWriteSchema>;

const ownerKey = (user: CloudflareAccessUser) => user.uid ?? user.email;
const getDb = async (): Promise<D1Database> => (await requireCloudflareEnv("DATABASE")).DATABASE;

const parseStoredScopes = (value: string): ApiScope[] => {
	const parsed = JSON.parse(value) as unknown;
	return Array.isArray(parsed)
		? parsed.filter((entry): entry is ApiScope => typeof entry === "string" && isApiScope(entry))
		: [];
};

const mapTokenRow = (row: TokenRow): StoredApiToken => ({
	...row,
	scopes: parseStoredScopes(row.scopes),
});

async function prepareNewToken(
	db: D1Database,
	meta: {
		ownerUid: string;
		ownerEmail: string;
		name: string;
		scopesJson: string;
		expiresAt: string | null;
		rotatedFromTokenId: string | null;
	},
) {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	const secret = `fdv_${base64Url(bytes)}`;
	const now = new Date().toISOString();
	const statement = db
		.prepare(INSERT_TOKEN_SQL)
		.bind(
			crypto.randomUUID(),
			meta.ownerUid,
			meta.ownerEmail,
			meta.name,
			secret.slice(0, 16),
			await sha256Hex(secret),
			meta.scopesJson,
			meta.expiresAt,
			now,
			now,
			meta.rotatedFromTokenId,
		);
	return { secret, statement };
}

export async function listApiTokensForUser(user: CloudflareAccessUser): Promise<StoredApiToken[]> {
	const db = await getDb();
	const result = await db
		.prepare(`SELECT ${TOKEN_COLUMNS} FROM api_tokens WHERE owner_uid = ? ORDER BY created_at DESC`)
		.bind(ownerKey(user))
		.all<TokenRow>();
	return (result.results ?? []).map(mapTokenRow);
}

export async function createApiToken(
	options: { user: CloudflareAccessUser } & TokenWriteInput,
): Promise<CreatedApiToken> {
	const { user, name, scopes, expiresAt } = options;
	const db = await getDb();
	const { secret, statement } = await prepareNewToken(db, {
		ownerUid: ownerKey(user),
		ownerEmail: user.email,
		name,
		scopesJson: JSON.stringify(scopes),
		expiresAt,
		rotatedFromTokenId: null,
	});
	const row = await statement.first<TokenRow>();
	if (!row) throw new Error("Failed to create token");
	return { token: mapTokenRow(row), secret };
}

export async function updateApiToken(
	options: { user: CloudflareAccessUser; tokenId: string } & TokenWriteInput,
): Promise<StoredApiToken | null> {
	const { user, tokenId, name, scopes, expiresAt } = options;
	const db = await getDb();
	const row = await db
		.prepare(
			`UPDATE api_tokens SET name = ?, scopes = ?, expires_at = ?, updated_at = ?
			 WHERE id = ? AND owner_uid = ? RETURNING ${TOKEN_COLUMNS}`,
		)
		.bind(
			name,
			JSON.stringify(scopes),
			expiresAt,
			new Date().toISOString(),
			tokenId,
			ownerKey(user),
		)
		.first<TokenRow>();
	return row ? mapTokenRow(row) : null;
}

export async function revokeApiToken(
	user: CloudflareAccessUser,
	tokenId: string,
): Promise<boolean> {
	const db = await getDb();
	const now = new Date().toISOString();
	const result = await db
		.prepare("UPDATE api_tokens SET revoked_at = ?, updated_at = ? WHERE id = ? AND owner_uid = ?")
		.bind(now, now, tokenId, ownerKey(user))
		.run();
	return (result.meta.changes ?? 0) > 0;
}

export async function rotateApiToken(options: {
	user: CloudflareAccessUser;
	tokenId: string;
}): Promise<CreatedApiToken | null> {
	const db = await getDb();
	const uid = ownerKey(options.user);
	const existing = await db
		.prepare(`SELECT ${TOKEN_COLUMNS} FROM api_tokens WHERE id = ? AND owner_uid = ? LIMIT 1`)
		.bind(options.tokenId, uid)
		.first<TokenRow>();
	if (!existing) return null;

	const now = new Date().toISOString();
	const { secret, statement } = await prepareNewToken(db, {
		ownerUid: existing.ownerUid,
		ownerEmail: existing.ownerEmail,
		name: existing.name,
		scopesJson: existing.scopes,
		expiresAt: existing.expiresAt,
		rotatedFromTokenId: existing.id,
	});
	const [, inserted] = await db.batch<TokenRow>([
		db
			.prepare(
				"UPDATE api_tokens SET revoked_at = ?, updated_at = ? WHERE id = ? AND owner_uid = ?",
			)
			.bind(now, now, options.tokenId, uid),
		statement,
	]);
	const row = inserted?.results[0];
	if (!row) throw new Error("Failed to rotate token");
	return { token: mapTokenRow(row), secret };
}

export async function verifyApiToken(
	secret: string,
	requiredScope: string,
): Promise<VerifiedApiToken | null> {
	const db = await getDb();
	const row = await db
		.prepare(`SELECT ${TOKEN_COLUMNS} FROM api_tokens WHERE token_hash = ? LIMIT 1`)
		.bind(await sha256Hex(secret))
		.first<TokenRow>();
	if (!row || row.revokedAt) return null;
	if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) return null;

	const token = mapTokenRow(row);
	if (!hasRequiredScope(token.scopes, requiredScope)) return null;

	// Throttle last_used_at writes so high-frequency API calls don't amplify D1 writes.
	const nowMs = Date.now();
	const lastUsedMs = row.lastUsedAt ? new Date(row.lastUsedAt).getTime() : Number.NaN;
	if (!Number.isFinite(lastUsedMs) || nowMs - lastUsedMs >= LAST_USED_THROTTLE_MS) {
		const now = new Date(nowMs).toISOString();
		await runInBackground(
			db
				.prepare("UPDATE api_tokens SET last_used_at = ?, updated_at = ? WHERE id = ?")
				.bind(now, now, row.id)
				.run(),
		);
	}

	return {
		token,
		owner: { email: row.ownerEmail, name: undefined, uid: row.ownerUid, common_name: undefined },
	};
}
