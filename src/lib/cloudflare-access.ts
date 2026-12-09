import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import { z } from "zod";

export interface CloudflareAccessUser {
	email: string;
	name: string | undefined;
	uid: string | undefined;
	common_name: string | undefined;
}

/** Loose so `/tools/access` sees all claims, while requiring `email` rejects service tokens. */
const accessClaimsSchema = z.looseObject({
	email: z.email(),
	sub: z.string().min(1),
	exp: z.number(),
	iat: z.number(),
	type: z.string().optional(),
	name: z.string().optional(),
	common_name: z.string().optional(),
	uid: z.string().optional(),
	country: z.string().optional(),
});

export type CloudflareAccessClaims = z.infer<typeof accessClaimsSchema>;
export type VerifiedAccessToken = { user: CloudflareAccessUser; claims: CloudflareAccessClaims };

export const parseAudienceList = (value: string | string[]): string[] =>
	typeof value === "string"
		? value
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
		: value;

// Hoist remote JWKS per fetcher + teamDomain so jose caches certs across requests.
type RemoteJwks = ReturnType<typeof createRemoteJWKSet>;
const jwksByFetcher = new WeakMap<typeof fetch, Map<string, RemoteJwks>>();

function getJwks(teamDomain: string, fetchImpl?: typeof fetch) {
	const fetcher = fetchImpl ?? fetch;
	let byDomain = jwksByFetcher.get(fetcher);
	if (!byDomain) {
		byDomain = new Map();
		jwksByFetcher.set(fetcher, byDomain);
	}
	let jwks = byDomain.get(teamDomain);
	if (!jwks) {
		jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`), {
			cacheMaxAge: 6 * 60 * 60 * 1000,
			cooldownDuration: 30_000,
			timeoutDuration: 5_000,
			...(fetchImpl ? { [customFetch]: fetchImpl } : {}),
		});
		byDomain.set(teamDomain, jwks);
	}
	return jwks;
}

export async function verifyCloudflareAccessToken({
	token,
	teamDomain,
	policyAud,
	fetchImpl,
}: {
	token: string;
	teamDomain: string;
	policyAud: string | string[];
	fetchImpl?: typeof fetch | undefined;
}): Promise<VerifiedAccessToken> {
	const { payload } = await jwtVerify(token, getJwks(teamDomain, fetchImpl), {
		issuer: teamDomain,
		audience: parseAudienceList(policyAud),
		requiredClaims: ["email", "sub", "exp"],
		clockTolerance: 5,
	});

	const claims = accessClaimsSchema.parse(payload);
	// Reject `org` login-session tokens; only `app` (or legacy untyped) tokens authorize requests.
	if (claims.type && claims.type !== "app") {
		throw new Error(`Unexpected Cloudflare Access token type: ${claims.type}`);
	}

	return {
		claims,
		user: {
			email: claims.email,
			name: claims.name ?? claims.common_name,
			uid: claims.uid,
			common_name: claims.common_name,
		},
	};
}
