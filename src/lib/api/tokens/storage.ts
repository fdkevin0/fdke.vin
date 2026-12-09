import { env, waitUntil } from "cloudflare:workers";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { API_SCOPES, type ApiScope, apiScopeSchema } from "@/lib/api/tokens/scopes";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";
import { sha256Hex } from "@/lib/crypto";
import { dbAll, dbChanged, dbFirst } from "@/lib/db";

const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
const TOKEN_COLS = `id, owner_uid AS ownerUid, owner_email AS ownerEmail, name, token_prefix AS prefix,
	scopes, expires_at AS expiresAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt,
	created_at AS createdAt, updated_at AS updatedAt, rotated_from_token_id AS rotatedFromTokenId`;
const INSERT_SQL = `INSERT INTO api_tokens (id, owner_uid, owner_email, name, token_prefix,
	token_hash, scopes, expires_at, last_used_at, revoked_at, created_at, updated_at,
	rotated_from_token_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?) RETURNING ${TOKEN_COLS}`;
const REVOKE_SQL =
	"UPDATE api_tokens SET revoked_at = ?, updated_at = ? WHERE id = ? AND owner_uid = ?";

export type StoredApiToken = {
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
};
export type CreatedApiToken = { token: StoredApiToken; secret: string };
export type VerifiedApiToken = { token: StoredApiToken; owner: CloudflareAccessUser };
type TokenRow = Omit<StoredApiToken, "scopes"> & { scopes: string };

export const tokenWriteSchema = z.object({
	name: z.string("Token name is required").trim().min(1, "Token name is required"),
	scopes: z
		.array(apiScopeSchema, "At least one scope is required")
		.min(1, "At least one scope is required")
		.transform((s) => [...new Set(s)]),
	expiresAt: z
		.union([z.string(), z.null()])
		.optional()
		.transform((value, ctx) => {
			if (!value) return null;
			const date = new Date(value);
			if (!Number.isNaN(date.getTime())) return date.toISOString();
			ctx.addIssue({ code: "custom", message: "Invalid expiresAt value" });
			return z.NEVER;
		}),
});
export type TokenWriteInput = z.output<typeof tokenWriteSchema>;

const ownerKey = (user: CloudflareAccessUser) => user.uid ?? user.email;
const mapRow = (row: TokenRow): StoredApiToken => {
	const parsed = JSON.parse(row.scopes) as unknown;
	return {
		...row,
		scopes: Array.isArray(parsed)
			? parsed.filter(
					(s): s is ApiScope => typeof s === "string" && API_SCOPES.includes(s as ApiScope),
				)
			: [],
	};
};

function prepareInsert(
	uid: string,
	email: string,
	name: string,
	scopesJson: string,
	expiresAt: string | null,
	rotatedFrom: string | null,
) {
	const secret = `fdv_${randomBytes(32).toString("base64url")}`;
	const now = new Date().toISOString();
	const statement = env.DATABASE.prepare(INSERT_SQL).bind(
		crypto.randomUUID(),
		uid,
		email,
		name,
		secret.slice(0, 16),
		sha256Hex(secret),
		scopesJson,
		expiresAt,
		now,
		now,
		rotatedFrom,
	);
	return { secret, statement };
}

export async function listApiTokensForUser(user: CloudflareAccessUser): Promise<StoredApiToken[]> {
	const rows = await dbAll<TokenRow>(
		env.DATABASE,
		`SELECT ${TOKEN_COLS} FROM api_tokens WHERE owner_uid = ? ORDER BY created_at DESC`,
		ownerKey(user),
	);
	return rows.map(mapRow);
}

export async function createApiToken({
	user,
	name,
	scopes,
	expiresAt,
}: { user: CloudflareAccessUser } & TokenWriteInput): Promise<CreatedApiToken> {
	const { secret, statement } = prepareInsert(
		ownerKey(user),
		user.email,
		name,
		JSON.stringify(scopes),
		expiresAt,
		null,
	);
	const row = await statement.first<TokenRow>();
	if (!row) throw new Error("Failed to create token");
	return { token: mapRow(row), secret };
}

export async function updateApiToken({
	user,
	tokenId,
	name,
	scopes,
	expiresAt,
}: {
	user: CloudflareAccessUser;
	tokenId: string;
} & TokenWriteInput): Promise<StoredApiToken | null> {
	const row = await dbFirst<TokenRow>(
		env.DATABASE,
		`UPDATE api_tokens SET name = ?, scopes = ?, expires_at = ?, updated_at = ?
		 WHERE id = ? AND owner_uid = ? RETURNING ${TOKEN_COLS}`,
		name,
		JSON.stringify(scopes),
		expiresAt,
		new Date().toISOString(),
		tokenId,
		ownerKey(user),
	);
	return row ? mapRow(row) : null;
}

export function revokeApiToken(user: CloudflareAccessUser, tokenId: string): Promise<boolean> {
	const now = new Date().toISOString();
	return dbChanged(env.DATABASE, REVOKE_SQL, now, now, tokenId, ownerKey(user));
}

export async function rotateApiToken({
	user,
	tokenId,
}: {
	user: CloudflareAccessUser;
	tokenId: string;
}): Promise<CreatedApiToken | null> {
	const uid = ownerKey(user);
	const existing = await dbFirst<TokenRow>(
		env.DATABASE,
		`SELECT ${TOKEN_COLS} FROM api_tokens WHERE id = ? AND owner_uid = ? LIMIT 1`,
		tokenId,
		uid,
	);
	if (!existing) return null;

	const now = new Date().toISOString();
	const { secret, statement } = prepareInsert(
		existing.ownerUid,
		existing.ownerEmail,
		existing.name,
		existing.scopes,
		existing.expiresAt,
		existing.id,
	);
	const [, inserted] = await env.DATABASE.batch<TokenRow>([
		env.DATABASE.prepare(REVOKE_SQL).bind(now, now, tokenId, uid),
		statement,
	]);
	const row = inserted?.results[0];
	if (!row) throw new Error("Failed to rotate token");
	return { token: mapRow(row), secret };
}

export async function verifyApiToken(
	secret: string,
	requiredScope: string,
): Promise<VerifiedApiToken | null> {
	const row = await dbFirst<TokenRow>(
		env.DATABASE,
		`SELECT ${TOKEN_COLS} FROM api_tokens WHERE token_hash = ? LIMIT 1`,
		sha256Hex(secret),
	);
	if (!row || row.revokedAt) return null;
	if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) return null;

	const token = mapRow(row);
	if (!token.scopes.includes("api.*") && !token.scopes.includes(requiredScope as ApiScope)) {
		return null;
	}

	// Throttle last_used_at writes so high-frequency API calls don't amplify D1 writes.
	const nowMs = Date.now();
	const lastUsedMs = row.lastUsedAt ? new Date(row.lastUsedAt).getTime() : Number.NaN;
	if (!Number.isFinite(lastUsedMs) || nowMs - lastUsedMs >= LAST_USED_THROTTLE_MS) {
		const now = new Date(nowMs).toISOString();
		waitUntil(
			env.DATABASE.prepare("UPDATE api_tokens SET last_used_at = ?, updated_at = ? WHERE id = ?")
				.bind(now, now, row.id)
				.run(),
		);
	}

	return {
		token,
		owner: { email: row.ownerEmail, name: undefined, uid: row.ownerUid, common_name: undefined },
	};
}
