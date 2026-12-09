import { describe, expect, it } from "vitest";
import { buildConnection, type IpProfile } from "@/lib/network/handler";
import {
	addressView,
	negotiateFormat,
	renderConnectionTable,
	renderHostnameText,
	renderProfileLine,
	renderProfileTable,
	wantsDetail,
} from "@/lib/network/render";

const connection = buildConnection("203.0.113.45", {
	colo: "LHR",
	httpProtocol: "HTTP/3",
	tlsVersion: "TLSv1.3",
	clientTcpRtt: 12,
	asn: 786,
	asOrganization: "Jisc Services Limited",
	country: "GB",
	city: "Glasgow",
	region: "Scotland",
});

const profile: IpProfile = {
	ip: "1.1.1.1",
	ipVersion: 4,
	country: "AU",
	countryName: "Australia",
	asn: 13335,
	asnName: "CLOUDFLARENET",
	asnOrgName: "Cloudflare, Inc.",
	asnCountry: "US",
	detail: null,
};

describe("addressView", () => {
	it("builds unified cards for connections and profiles without leaking absent fields", () => {
		const own = addressView(connection);
		expect(own.ip).toBe(connection.ip);
		expect(own.identity).toContain("Glasgow");
		expect(own.rows).toContainEqual(["TLS", "TLSv1.3"]);
		expect(own.rows).toContainEqual(["ASN", "AS786 Jisc Services Limited"]);

		const remote = addressView({
			...profile,
			detail: {
				registry: "APNIC",
				website: "cloudflare.com",
				estimatedUsers: 0,
				confidenceLevel: null,
				relatedAsns: [{ asn: 209242, name: null }],
			},
		});
		expect(remote.identity).toBe("IPv4 · 🇦🇺 Australia");
		expect(remote.rows).toEqual([
			["ASN", "AS13335 CLOUDFLARENET"],
			["Org", "Cloudflare, Inc."],
			["Registry", "APNIC"],
			["Website", "cloudflare.com"],
			["Est. users", "0"],
			["Related", "AS209242"],
		]);
		expect(addressView(buildConnection("", {}))).toEqual({ ip: "", identity: "", rows: [] });
	});
});

describe("negotiateFormat & wantsDetail", () => {
	const accept = (value: string) => new Headers({ Accept: value });
	const root = new URL("https://ip.fdke.vin/");

	it("negotiates text/html/json from Accept and honors ?format override", () => {
		expect(negotiateFormat(root, accept("*/*"))).toBe("text");
		expect(negotiateFormat(root, new Headers())).toBe("text");
		expect(negotiateFormat(root, accept("text/html,application/xhtml+xml,*/*;q=0.8"))).toBe("html");
		expect(negotiateFormat(root, accept("application/json"))).toBe("json");
		expect(negotiateFormat(root, accept("text/html;q=0"))).toBe("text");
		expect(negotiateFormat(new URL("https://ip.fdke.vin/?format=json"), accept("text/html"))).toBe(
			"json",
		);

		expect(wantsDetail(new URL("https://ip.fdke.vin/?detail"))).toBe(true);
		expect(wantsDetail(new URL("https://ip.fdke.vin/?detail=1"))).toBe(true);
		expect(wantsDetail(new URL("https://ip.fdke.vin/?detail=0"))).toBe(false);
		expect(wantsDetail(root)).toBe(false);
	});
});

describe("text rendering", () => {
	it("aligns connection tables, omits missing fields, and strips Tor T1 pseudo-country", () => {
		expect(renderConnectionTable(connection)).toBe(
			[
				"IP        203.0.113.45",
				"Version   IPv4",
				"Location  Glasgow, Scotland, GB",
				"ASN       AS786 Jisc Services Limited",
				"Colo      LHR",
				"Protocol  HTTP/3",
				"TLS       TLSv1.3",
				"RTT       12 ms",
				"",
			].join("\n"),
		);
		expect(renderConnectionTable(buildConnection("203.0.113.45", { colo: "LHR" }))).toBe(
			["IP       203.0.113.45", "Version  IPv4", "Colo     LHR", ""].join("\n"),
		);
		expect(
			renderConnectionTable(buildConnection("203.0.113.45", { country: "T1", colo: "LHR" })),
		).not.toContain("T1");
	});

	it("drops absent profile fields, hides unfetched detail, and indents multi-IP hostnames", () => {
		expect(renderProfileLine({ ...profile, asn: null, asnName: null })).toBe("1.1.1.1  AU\n");
		expect(renderProfileTable(profile)).not.toContain("Registry");

		const multi = renderHostnameText(
			"example.com",
			[
				{ ...profile, ip: "93.184.216.34" },
				{ ...profile, ip: "2606:2800::1" },
			],
			false,
		);
		expect(multi.split("\n")[1]).toBe("              2606:2800::1");
	});
});
