import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";

export interface CloudflareAccessUser {
	email: string;
	name: string | undefined;
	uid: string | undefined;
	common_name: string | undefined;
}

/**
 * Loose object so `/tools/access` can still inspect all Cloudflare claims, while
 * requiring `email` to reject service-token JWTs (which only carry `common_name`).
 */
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

export interface VerifiedAccessToken {
	user: CloudflareAccessUser;
	claims: CloudflareAccessClaims;
}

export const parseAudienceList = (value: string | string[]): string[] =>
	typeof value === "string"
		? value
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
		: value;

export const getLocalMockUser = (): CloudflareAccessUser => ({
	email: "local-dev@example.com",
	name: "Local Developer",
	uid: "local-dev-uid",
	common_name: "local-dev",
});

// Hoist remote JWK sets to isolate scope so jose caches certs across requests.
type RemoteJwks = ReturnType<typeof createRemoteJWKSet>;
const jwksByTeamDomain = new Map<string, RemoteJwks>();

function getJwks(teamDomain: string): RemoteJwks {
	const cached = jwksByTeamDomain.get(teamDomain);
	if (cached) return cached;
	const jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`), {
		cacheMaxAge: 6 * 60 * 60 * 1000,
		cooldownDuration: 30_000,
		timeoutDuration: 5_000,
	});
	jwksByTeamDomain.set(teamDomain, jwks);
	return jwks;
}

export async function verifyCloudflareAccessToken({
	token,
	teamDomain,
	policyAud,
}: {
	token: string;
	teamDomain: string;
	policyAud: string | string[];
}): Promise<VerifiedAccessToken> {
	const { payload } = await jwtVerify(token, getJwks(teamDomain), {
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
