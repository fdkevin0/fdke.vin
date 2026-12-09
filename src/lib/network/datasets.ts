import { type RadarOptions, radarGet } from "@/lib/network/handler";

const DEFAULT_DATE_RANGE = "7d";
type SummaryMap = Record<string, string | number>;
type SummaryResult = { summary_0?: SummaryMap };
type RankingResult = { top_0?: { rank?: number; domain?: string }[] };
type AsnEntry = { asn?: number; name?: string };

const radarSafe =
	(options: RadarOptions) =>
	<T>(path: string, params: Record<string, string | number | undefined>): Promise<T | null> =>
		radarGet<T>(path, params, options).catch(() => null);
const asnLabel = (asn?: number, name?: string) =>
	asn ? `AS${asn}${name ? ` ${name}` : ""}` : null;
const nonEmpty = (list: (string | null | undefined)[]) =>
	list.filter((v): v is string => Boolean(v));
const toFloat = (raw: string | number | undefined) => {
	const v = typeof raw === "number" ? raw : raw === undefined ? Number.NaN : Number.parseFloat(raw);
	return Number.isFinite(v) ? v : null;
};

/** Radar renames `summary_0` keys across dimensions; accept known spellings per metric. */
const ADOPTION_METRICS: readonly [string, string, string, string[]][] = [
	["ipv6", "IPv6", "/http/summary/ip_version", ["IPv6", "ipv6"]],
	["http3", "HTTP/3", "/http/summary/http_version", ["HTTPv3", "http3", "HTTP/3"]],
	["tls13", "TLS 1.3", "/http/summary/tls_version", ["TLS 1.3", "TLSv1_3", "TLSv1.3"]],
	["mobile", "Mobile", "/http/summary/device_type", ["mobile", "MOBILE"]],
	[
		"bots",
		"Automated traffic",
		"/http/summary/bot_class",
		["bot", "LIKELY_AUTOMATED", "likelyAutomated"],
	],
];

const pickShare = (summary: SummaryMap | undefined, aliases: string[]) =>
	summary ? (aliases.map((a) => toFloat(summary[a])).find((v) => v !== null) ?? null) : null;

export async function fetchAdoption(country: string | null, options: RadarOptions) {
	const get = radarSafe(options);
	const metrics = await Promise.all(
		ADOPTION_METRICS.map(async ([key, label, path, aliases]) => {
			const [local, global] = await Promise.all([
				country
					? get<SummaryResult>(path, { location: country, dateRange: DEFAULT_DATE_RANGE })
					: null,
				get<SummaryResult>(path, { dateRange: DEFAULT_DATE_RANGE }),
			]);
			return {
				key,
				label,
				local: pickShare(local?.summary_0, aliases),
				global: pickShare(global?.summary_0, aliases),
			};
		}),
	);
	return { country, dateRange: DEFAULT_DATE_RANGE, metrics };
}

/** Verified outages and unconfirmed traffic anomalies stay separate per Radar's glossary. */
export async function fetchHealth(options: RadarOptions) {
	const get = radarSafe(options);
	type Outage = {
		startDate?: string;
		endDate?: string;
		scope?: string;
		linkedUrl?: string;
		outage?: { outageCause?: string; outageType?: string };
		locationsDetails?: { name?: string }[];
		asnsDetails?: AsnEntry[];
	};
	type Anomaly = {
		type?: string;
		startDate?: string;
		endDate?: string;
		locationDetails?: { name?: string };
		asnDetails?: AsnEntry;
	};
	const [outagesRes, anomaliesRes] = await Promise.all([
		get<{ annotations?: Outage[] }>("/annotations/outages", { limit: 8 }),
		get<{ trafficAnomalies?: Anomaly[] }>("/traffic_anomalies", { limit: 8, status: "VERIFIED" }),
	]);
	return {
		outages: (outagesRes?.annotations ?? []).map((i) => ({
			verified: true as boolean,
			scope: i.scope ?? i.outage?.outageType ?? null,
			cause: i.outage?.outageCause ?? null,
			locations: nonEmpty((i.locationsDetails ?? []).map((l) => l.name)),
			asns: nonEmpty((i.asnsDetails ?? []).map((e) => asnLabel(e.asn, e.name))),
			startDate: i.startDate ?? null,
			endDate: i.endDate ?? null,
			linkedUrl: i.linkedUrl ?? null,
		})),
		anomalies: (anomaliesRes?.trafficAnomalies ?? []).map((i) => ({
			verified: false as boolean,
			scope: i.type ?? null,
			cause: null as string | null,
			locations: nonEmpty([i.locationDetails?.name]),
			asns: nonEmpty([asnLabel(i.asnDetails?.asn, i.asnDetails?.name)]),
			startDate: i.startDate ?? null,
			endDate: i.endDate ?? null,
			linkedUrl: null as string | null,
		})),
	};
}

export async function fetchRouting(options: RadarOptions) {
	const get = radarSafe(options);
	type Hijack = {
		hijacker_asn?: number;
		victim_asns?: number[];
		prefixes?: string[];
		confidence_score?: number;
		starttime?: string;
	};
	type Leak = {
		leak_asn?: number;
		leak_seg?: number[];
		prefix_count?: number;
		min_ts?: string;
		finished?: boolean;
	};
	const [hijacks, leaks] = await Promise.all([
		get<{ events?: Hijack[] }>("/bgp/hijacks/events", { per_page: 6 }),
		get<{ events?: Leak[] }>("/bgp/leaks/events", { per_page: 6 }),
	]);
	const conf = (s?: number) =>
		s === undefined ? null : s >= 80 ? "high" : s >= 40 ? "medium" : "low";
	return {
		events: [
			...(hijacks?.events ?? []).map((e) => ({
				kind: "hijack" as const,
				prefix: e.prefixes?.[0] ?? null,
				confidence: conf(e.confidence_score),
				detectedOrigin: asnLabel(e.hijacker_asn),
				expectedOrigin: asnLabel(e.victim_asns?.[0]),
				startDate: e.starttime ?? null,
			})),
			...(leaks?.events ?? []).map((e) => ({
				kind: "leak" as const,
				prefix: null,
				confidence: null,
				detectedOrigin: asnLabel(e.leak_asn),
				expectedOrigin: null,
				startDate: e.min_ts ?? null,
				path: (e.leak_seg ?? []).map((asn) => `AS${asn}`),
				prefixCount: e.prefix_count ?? null,
				finished: e.finished ?? null,
			})),
		],
	};
}

export async function fetchRankings(country: string | null, options: RadarOptions) {
	const get = radarSafe(options);
	const [popular, trending, layer3, layer7] = await Promise.all([
		get<RankingResult>("/ranking/top", {
			limit: 10,
			rankingType: "POPULAR",
			location: country ?? undefined,
		}),
		get<RankingResult>("/ranking/top", { limit: 10, rankingType: "TRENDING_RISE" }),
		get<SummaryResult>("/attacks/layer3/summary/protocol", { dateRange: DEFAULT_DATE_RANGE }),
		get<SummaryResult>("/attacks/layer7/summary/mitigation_product", {
			dateRange: DEFAULT_DATE_RANGE,
		}),
	]);
	const ranking = (res: RankingResult | null) =>
		(res?.top_0 ?? [])
			.map((e, i) => ({ rank: e.rank ?? i + 1, domain: e.domain ?? "" }))
			.filter((e) => e.domain);
	const shares = (summary: SummaryMap | undefined) =>
		Object.entries(summary ?? {})
			.flatMap(([label, raw]) => {
				const percentage = toFloat(raw);
				return percentage !== null ? [{ label, percentage }] : [];
			})
			.sort((a, b) => b.percentage - a.percentage)
			.slice(0, 5);
	return {
		country,
		popular: ranking(popular),
		trending: ranking(trending),
		ddosLayer3: shares(layer3?.summary_0),
		ddosLayer7: shares(layer7?.summary_0),
	};
}

export type AdoptionSnapshot = Awaited<ReturnType<typeof fetchAdoption>>;
export type HealthSnapshot = Awaited<ReturnType<typeof fetchHealth>>;
export type RoutingSnapshot = Awaited<ReturnType<typeof fetchRouting>>;
export type RankingsSnapshot = Awaited<ReturnType<typeof fetchRankings>>;
