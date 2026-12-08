import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { verifyCloudflareAccessToken } from "@/lib/cloudflare-access";

const TEAM_DOMAIN = "https://test-team.cloudflareaccess.com";
const AUD = "aud-primary";
const OTHER_AUD = "aud-secondary";

let privateKey: CryptoKey;
const fetchCalls: string[] = [];

async function sign(claims: Record<string, unknown>, overrides: { iss?: string } = {}) {
	return new SignJWT({ type: "app", ...claims })
		.setProtectedHeader({ alg: "RS256" })
		.setIssuer(overrides.iss ?? TEAM_DOMAIN)
		.setAudience(AUD)
		.setIssuedAt()
		.setExpirationTime("1h")
		.sign(privateKey);
}

const validClaims = {
	email: "owner@example.com",
	sub: "sub-123",
	uid: "uid-123",
	common_name: "owner",
	country: "GB",
};

beforeAll(async () => {
	const keyPair = await generateKeyPair("RS256", { extractable: true });
	privateKey = keyPair.privateKey;
	const jwksBody = JSON.stringify({
		keys: [{ ...(await exportJWK(keyPair.publicKey)), alg: "RS256", use: "sig" }],
	});

	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: URL | RequestInfo) => {
			fetchCalls.push(String(input));
			return new Response(jwksBody, { headers: { "Content-Type": "application/json" } });
		}),
	);
});

afterAll(() => {
	vi.unstubAllGlobals();
});

describe("verifyCloudflareAccessToken", () => {
	it("accepts a well-formed token and maps claims to a user", async () => {
		const verified = await verifyCloudflareAccessToken({
			token: await sign(validClaims),
			teamDomain: TEAM_DOMAIN,
			policyAud: `${AUD}, ${OTHER_AUD}`,
		});

		expect(verified.user).toEqual({
			email: "owner@example.com",
			name: "owner",
			uid: "uid-123",
			common_name: "owner",
		});
		expect(verified.claims.country).toBe("GB");
	});

	it("rejects a service token without an email claim", async () => {
		const { email: _email, ...withoutEmail } = validClaims;
		await expect(
			verifyCloudflareAccessToken({
				token: await sign({ ...withoutEmail, common_name: "service-token" }),
				teamDomain: TEAM_DOMAIN,
				policyAud: AUD,
			}),
		).rejects.toThrow();
	});

	it("rejects an org login-session token", async () => {
		await expect(
			verifyCloudflareAccessToken({
				token: await sign({ ...validClaims, type: "org" }),
				teamDomain: TEAM_DOMAIN,
				policyAud: AUD,
			}),
		).rejects.toThrow(/token type/);
	});

	it("caches the remote key set per team domain across requests", async () => {
		const teamDomain = "https://cache-probe.cloudflareaccess.com";
		const before = fetchCalls.length;
		const token = await sign(validClaims, { iss: teamDomain });

		await verifyCloudflareAccessToken({ token, teamDomain, policyAud: AUD });
		await verifyCloudflareAccessToken({ token, teamDomain, policyAud: AUD });
		await verifyCloudflareAccessToken({ token, teamDomain, policyAud: AUD });

		const fetched = fetchCalls.slice(before).filter((url) => url.includes("cache-probe"));
		expect(fetched).toEqual([`${teamDomain}/cdn-cgi/access/certs`]);
	});
});
