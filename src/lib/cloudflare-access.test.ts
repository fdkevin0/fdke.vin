import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { verifyCloudflareAccessToken } from "@/lib/cloudflare-access";
import { routeFetch } from "@/lib/testing/fake-d1";

const TEAM_DOMAIN = "https://test-team.cloudflareaccess.com";
const AUD = "aud-primary";
const VALID = {
	email: "owner@example.com",
	sub: "sub-123",
	uid: "uid-123",
	common_name: "owner",
	country: "GB",
};

let privateKey: CryptoKey;
let jwksBody: string;

const sign = (claims: Record<string, unknown>, iss = TEAM_DOMAIN) =>
	new SignJWT({ type: "app", ...claims })
		.setProtectedHeader({ alg: "RS256" })
		.setIssuer(iss)
		.setAudience(AUD)
		.setIssuedAt()
		.setExpirationTime("1h")
		.sign(privateKey);

const makeJwksFetch = () =>
	routeFetch([
		[
			"/cdn-cgi/access/certs",
			new Response(jwksBody, { headers: { "Content-Type": "application/json" } }),
		],
	]);

beforeAll(async () => {
	const keyPair = await generateKeyPair("RS256", { extractable: true });
	privateKey = keyPair.privateKey;
	jwksBody = JSON.stringify({
		keys: [{ ...(await exportJWK(keyPair.publicKey)), alg: "RS256", use: "sig" }],
	});
});

describe("verifyCloudflareAccessToken", () => {
	it("accepts a well-formed token and maps claims to a user", async () => {
		const { fetchImpl } = makeJwksFetch();
		const verified = await verifyCloudflareAccessToken({
			token: await sign(VALID),
			teamDomain: TEAM_DOMAIN,
			policyAud: `${AUD}, aud-secondary`,
			fetchImpl,
		});
		expect(verified.user).toEqual({
			email: "owner@example.com",
			name: "owner",
			uid: "uid-123",
			common_name: "owner",
		});
		expect(verified.claims.country).toBe("GB");
	});

	it("rejects service tokens without email and org login-session tokens", async () => {
		const { fetchImpl } = makeJwksFetch();
		const { email: _, ...withoutEmail } = VALID;
		await expect(
			verifyCloudflareAccessToken({
				token: await sign({ ...withoutEmail, common_name: "service-token" }),
				teamDomain: TEAM_DOMAIN,
				policyAud: AUD,
				fetchImpl,
			}),
		).rejects.toThrow();

		await expect(
			verifyCloudflareAccessToken({
				token: await sign({ ...VALID, type: "org" }),
				teamDomain: TEAM_DOMAIN,
				policyAud: AUD,
				fetchImpl,
			}),
		).rejects.toThrow(/token type/);
	});

	it("caches the remote key set per team domain across requests", async () => {
		const teamDomain = "https://cache-probe.cloudflareaccess.com";
		const { fetchImpl, urls } = makeJwksFetch();
		const token = await sign(VALID, teamDomain);

		await verifyCloudflareAccessToken({ token, teamDomain, policyAud: AUD, fetchImpl });
		await verifyCloudflareAccessToken({ token, teamDomain, policyAud: AUD, fetchImpl });
		await verifyCloudflareAccessToken({ token, teamDomain, policyAud: AUD, fetchImpl });

		expect(urls).toEqual([`${teamDomain}/cdn-cgi/access/certs`]);
	});
});
