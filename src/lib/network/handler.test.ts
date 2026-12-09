import { describe, expect, it } from "vitest";
import { handleLookupHostRequest, TOOL_PAGE_URL } from "@/lib/network/handler";
import { routeFetch } from "@/lib/testing/fake-d1";

const CLIENT_IP = "203.0.113.45";
const RADAR_IP = {
	success: true,
	result: {
		ip: {
			ip: "1.1.1.1",
			ipVersion: "IPv4",
			location: "AU",
			locationName: "Australia",
			asn: 13335,
			asnName: "CLOUDFLARENET",
			asnOrgName: "Cloudflare, Inc.",
			asnLocation: "US",
		},
	},
};
const RADAR_ASN = {
	success: true,
	result: {
		asn: {
			asn: 13335,
			source: "APNIC",
			website: "cloudflare.com",
			estimatedUsers: { estimatedUsers: 1_240_000 },
			related: [{ asn: 209242, name: "CLOUDFLARE-SPECTRUM" }],
		},
	},
};

const jsonRes = (body: unknown, status = 200) => Response.json(body, { status });

const radarFetch = () =>
	routeFetch(
		[
			["/entities/asns/ip", jsonRes(RADAR_ASN)],
			["/entities/ip", jsonRes(RADAR_IP)],
			["type=AAAA", jsonRes({ Status: 0, Answer: [{ type: 28, data: "2606:4700::1111" }] })],
			["type=A", jsonRes({ Status: 0, Answer: [{ type: 1, data: "1.1.1.1" }] })],
		],
		() => jsonRes({ success: false, errors: [{ code: 7003, message: "Not found" }] }, 404),
	);

const get = (path: string, headers: Record<string, string> = {}) =>
	new Request(`https://ip.fdke.vin${path}`, {
		headers: { "CF-Connecting-IP": CLIENT_IP, Accept: "*/*", ...headers },
	});

describe("the caller's own connection", () => {
	it("serves bare IP with no-store and zero upstream calls even without a token", async () => {
		const { fetchImpl, urls } = radarFetch();
		const res = await handleLookupHostRequest(get("/"), { token: undefined, fetchImpl });

		expect(res.status).toBe(200);
		expect(await res.text()).toBe(`${CLIENT_IP}\n`);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(urls).toEqual([]);
	});

	it("serves JSON at /json and redirects browsers to the tool page", async () => {
		const json = await handleLookupHostRequest(get("/json"), { token: "t" });
		expect(json.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
		expect(JSON.parse(await json.text())).toMatchObject({ ip: CLIENT_IP, ipVersion: 4 });

		const root = await handleLookupHostRequest(get("/", { Accept: "text/html" }), { token: "t" });
		expect(root.status).toBe(302);
		expect(root.headers.get("Location")).toBe(TOOL_PAGE_URL);

		const direct = await handleLookupHostRequest(get("/1.1.1.1", { Accept: "text/html" }), {
			token: "t",
		});
		expect(direct.status).toBe(302);
		expect(direct.headers.get("Location")).toBe(`${TOOL_PAGE_URL}/1.1.1.1`);
	});
});

describe("address and hostname lookup", () => {
	it("spends 1 Radar call without ?detail, 2 with ?detail, caches 1 day, and sends bearer auth", async () => {
		const { fetchImpl, urls, requests } = radarFetch();
		const brief = await handleLookupHostRequest(get("/1.1.1.1"), { token: "secret", fetchImpl });
		expect(await brief.text()).toBe("1.1.1.1  AS13335  CLOUDFLARENET  AU\n");
		expect(brief.headers.get("Cache-Control")).toBe("public, max-age=86400");
		expect(urls).toHaveLength(1);
		expect(urls[0]).toContain("/radar/entities/ip?ip=1.1.1.1");
		expect(requests[0]?.headers.get("Authorization")).toBe("Bearer secret");

		const detailFetch = radarFetch();
		const detailed = await handleLookupHostRequest(get("/1.1.1.1?detail=1"), {
			token: "t",
			fetchImpl: detailFetch.fetchImpl,
		});
		const body = await detailed.text();
		expect(body).toContain("Registry    APNIC");
		expect(body).toContain("Est. users  1,240,000");
		expect(detailFetch.urls).toHaveLength(2);
	});

	it("resolves hostnames over DoH then profiles each address, and handles empty DNS without Radar", async () => {
		const { fetchImpl, urls } = radarFetch();
		const res = await handleLookupHostRequest(get("/one.one.one.one"), { token: "t", fetchImpl });
		const body = await res.text();
		expect(body).toContain("one.one.one.one → 1.1.1.1");
		expect(body).toContain("AS13335  CLOUDFLARENET  AU");
		expect(urls.filter((u) => u.includes("dns-query"))).toHaveLength(2);

		const empty = routeFetch([], () => jsonRes({ Status: 0, Answer: [] }));
		const none = await handleLookupHostRequest(get("/nothing.example"), {
			token: "t",
			fetchImpl: empty.fetchImpl,
		});
		expect(await none.text()).toBe("nothing.example → no A or AAAA records\n");
		expect(empty.urls.every((u) => u.includes("dns-query"))).toBe(true);
	});
});

describe("failure modes and edge routes", () => {
	it("maps unconfigured (503), rate-limited (429 + Retry-After, no retry), cost (422), and prototype error codes (502)", async () => {
		const unconf = await handleLookupHostRequest(get("/1.1.1.1"), { token: undefined });
		expect(unconf.status).toBe(503);
		expect(await unconf.text()).toContain("curl ip.fdke.vin` still works");

		const rateLimited = routeFetch([], () =>
			jsonRes({ success: false, errors: [{ code: 1015, message: "Too many requests" }] }, 429),
		);
		const r429 = await handleLookupHostRequest(get("/1.1.1.1"), {
			token: "t",
			fetchImpl: rateLimited.fetchImpl,
		});
		expect(r429.status).toBe(429);
		expect(r429.headers.get("Retry-After")).toBe("60");
		expect(r429.headers.get("Cache-Control")).toBe("no-store");
		expect(rateLimited.urls).toHaveLength(1);

		const r422 = await handleLookupHostRequest(get("/1.1.1.1"), {
			token: "t",
			fetchImpl: routeFetch([], () =>
				jsonRes(
					{ success: false, errors: [{ code: 2002, message: "Query is above max cost" }] },
					422,
				),
			).fetchImpl,
		});
		expect(r422.status).toBe(422);

		const protoCode = await handleLookupHostRequest(get("/1.1.1.1"), {
			token: "t",
			fetchImpl: routeFetch([], () =>
				jsonRes({
					success: false,
					errors: [{ code: "toString" as unknown as number, message: "bad" }],
				}),
			).fetchImpl,
		});
		expect(protoCode.status).toBe(502);
	});

	it("decodes percent-encoded IPv6, rejects invalid/multi-slash paths and methods, and serves exact robots.txt", async () => {
		const { fetchImpl, urls } = radarFetch();
		const v6 = await handleLookupHostRequest(get("/2606%3A4700%3A%3A1111"), {
			token: "t",
			fetchImpl,
		});
		expect(v6.status).toBe(200);
		expect(urls[0]).toContain("ip=2606%3A4700%3A%3A1111");

		const badPct = await handleLookupHostRequest(get("/%E0%A4%A"), { token: "t" });
		expect(badPct.status).toBe(400);
		expect(await badPct.text()).toContain("curl ip.fdke.vin/1.1.1.1");

		expect((await handleLookupHostRequest(get("/not%20a%20host"), { token: "t" })).status).toBe(
			400,
		);
		expect((await handleLookupHostRequest(get("/1.1.1.1/extra"), { token: "t" })).status).toBe(400);
		expect((await handleLookupHostRequest(get("//1.1.1.1//"), { token: "t" })).status).toBe(400);
		expect((await handleLookupHostRequest(get("/robots.txt/extra"), { token: "t" })).status).toBe(
			400,
		);

		const post = await handleLookupHostRequest(
			new Request("https://ip.fdke.vin/", { method: "POST" }),
			{ token: "t" },
		);
		expect(post.status).toBe(405);
		expect(post.headers.get("Allow")).toBe("GET, HEAD");

		const robots = await handleLookupHostRequest(get("/robots.txt"), { token: "t" });
		expect(await robots.text()).toBe("User-agent: *\nDisallow: /\n");
	});
});
