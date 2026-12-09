import { describe, expect, it } from "vitest";
import { fetchAdoption, fetchHealth, fetchRankings, fetchRouting } from "@/lib/network/datasets";
import { routeFetch } from "@/lib/testing/fake-d1";

const ok = (result: unknown) => Response.json({ success: true, result });
const fail = () => Response.json({ success: false, errors: [{ code: 2000 }] });
const summary = (summary_0: Record<string, string>) => ok({ summary_0 });

describe("fetchAdoption", () => {
	it("fetches local + global shares, skips local without country, accepts key aliases, and degrades per metric", async () => {
		const withCc = routeFetch(
			[
				["ip_version?location=GB", summary({ IPv4: "58.0", IPv6: "42.0" })],
				["ip_version", summary({ IPv4: "58.0", IPv6: "38.4" })],
			],
			() => summary({}),
		);
		const gb = await fetchAdoption("GB", { token: "t", fetchImpl: withCc.fetchImpl });
		expect(gb.metrics.find((m) => m.key === "ipv6")).toMatchObject({ local: 42, global: 38.4 });
		expect(withCc.urls).toHaveLength(10);

		const globalOnly = routeFetch(
			[
				["http_version", fail()],
				["tls_version", summary({ TLSv1_3: "94.2" })],
			],
			() => summary({ IPv6: "38.4" }),
		);
		const world = await fetchAdoption(null, { token: "t", fetchImpl: globalOnly.fetchImpl });
		expect(globalOnly.urls).toHaveLength(5);
		expect(globalOnly.urls.every((u) => !u.includes("location="))).toBe(true);
		expect(world.metrics.find((m) => m.key === "ipv6")).toMatchObject({
			local: null,
			global: 38.4,
		});
		expect(world.metrics.find((m) => m.key === "tls13")?.global).toBe(94.2);
		expect(world.metrics.find((m) => m.key === "http3")?.global).toBeNull();
	});
});

describe("fetchHealth", () => {
	it("separates verified outages from unconfirmed anomalies and degrades to empty lists on error", async () => {
		const { fetchImpl } = routeFetch([
			[
				"/traffic_anomalies",
				ok({
					trafficAnomalies: [
						{ type: "AS", asnDetails: { asn: 9829, name: "BSNL" }, startDate: "2026-07-24" },
					],
				}),
			],
			[
				"/annotations/outages",
				ok({
					annotations: [
						{
							outage: { outageCause: "CABLE_CUT", outageType: "NATIONWIDE" },
							locationsDetails: [{ name: "Syria" }],
							startDate: "2026-07-20",
						},
					],
				}),
			],
		]);
		const snap = await fetchHealth({ token: "t", fetchImpl });
		expect(snap.outages[0]).toMatchObject({
			verified: true,
			cause: "CABLE_CUT",
			locations: ["Syria"],
		});
		expect(snap.anomalies[0]).toMatchObject({ verified: false, asns: ["AS9829 BSNL"] });

		await expect(
			fetchHealth({ token: "t", fetchImpl: routeFetch([], fail).fetchImpl }),
		).resolves.toEqual({ outages: [], anomalies: [] });
	});
});

describe("fetchRouting", () => {
	it("labels hijacks/leaks distinctly, buckets confidence, and tolerates partial feed failure", async () => {
		const { fetchImpl, urls } = routeFetch([
			[
				"/hijacks/",
				ok({
					events: [
						{
							hijacker_asn: 1234,
							victim_asns: [5678],
							prefixes: ["195.0.113.0/24"],
							confidence_score: 90,
							starttime: "2026-07-24",
						},
					],
				}),
			],
			[
				"/leaks/",
				ok({
					events: [
						{
							leak_asn: 4321,
							leak_seg: [1234, 4321, 8765],
							prefix_count: 0,
							min_ts: "2026-07-24T12:30:00Z",
							finished: false,
						},
					],
				}),
			],
		]);
		const snap = await fetchRouting({ token: "t", fetchImpl });
		expect(snap.events[0]).toMatchObject({
			kind: "hijack",
			prefix: "195.0.113.0/24",
			confidence: "high",
			detectedOrigin: "AS1234",
			expectedOrigin: "AS5678",
		});
		expect(snap.events[1]).toMatchObject({
			kind: "leak",
			detectedOrigin: "AS4321",
			path: ["AS1234", "AS4321", "AS8765"],
			prefixCount: 0,
			finished: false,
			confidence: null,
		});
		expect(urls.map((u) => new URL(u).searchParams.get("per_page"))).toEqual(["6", "6"]);

		const partial = await fetchRouting({
			token: "t",
			fetchImpl: routeFetch([
				["/leaks/", fail()],
				["/hijacks/", ok({ events: [{ hijacker_asn: 1234 }] })],
			]).fetchImpl,
		});
		expect(partial.events).toHaveLength(1);
	});
});

describe("fetchRankings", () => {
	it("filters popular by country, keeps trending global, and sorts attack shares descending", async () => {
		const { fetchImpl, urls } = routeFetch(
			[["/ranking/top", ok({ top_0: [{ rank: 1, domain: "google.com" }] })]],
			() => summary({ ICMP: "5.0", TCP: "68.0", UDP: "27.0" }),
		);
		const snap = await fetchRankings("GB", { token: "t", fetchImpl });
		const calls = urls.filter((u) => u.includes("/ranking/top"));
		expect(snap.popular[0]).toEqual({ rank: 1, domain: "google.com" });
		expect(calls.filter((u) => u.includes("location=GB"))).toHaveLength(1);
		expect(calls.filter((u) => u.includes("TRENDING_RISE"))).toHaveLength(1);
		expect(snap.ddosLayer3.map((s) => s.label)).toEqual(["TCP", "UDP", "ICMP"]);
	});
});
