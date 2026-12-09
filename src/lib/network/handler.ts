import { HttpError, routeSegments, withEdgeCache } from "@/lib/api/http";
import * as render from "@/lib/network/render";

/** Must match the `custom_domain` route in `wrangler.jsonc`. */
export const LOOKUP_HOST = "ip.fdke.vin";
export const TOOL_PAGE_URL = "https://fdke.vin/tools/network";

const TEXT_HEADERS = { "Content-Type": "text/plain; charset=utf-8" };
const CORS_HEADERS = { "Access-Control-Allow-Origin": "*" };
const RADAR_BASE_URL = "https://api.cloudflare.com/client/v4/radar";
const UNCONFIGURED_MSG =
	"Address lookups are unavailable: Radar is not configured. `curl ip.fdke.vin` still works.";
/** Radar error codes mapped to HTTP statuses; never retried (rate budget is undocumented). */
const ERROR_CODE_STATUS = new Map<number, number>([
	[2000, 500],
	[2001, 400],
	[2002, 422],
	[1015, 429],
	[7003, 404],
]);
/** Dotted-quad only; avoids URL parser shorthand expansion (`1.1` → `1.0.0.1`). */
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HOSTNAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const CF_STRING_KEYS = [
	"colo",
	"httpProtocol",
	"tlsVersion",
	"tlsCipher",
	"asOrganization",
	"country",
	"continent",
	"city",
	"region",
	"postalCode",
	"latitude",
	"longitude",
	"timezone",
] as const;
const DOH_TYPES = [
	["A", 1],
	["AAAA", 28],
] as const;

type CfStringKey = (typeof CF_STRING_KEYS)[number];
export type LookupTarget = { kind: "ip"; ip: string } | { kind: "hostname"; hostname: string };
export type ConnectionSource = Partial<
	Record<CfStringKey | "isEUCountry", string | undefined> &
		Record<"clientTcpRtt" | "asn", number | undefined>
>;
export interface RadarOptions {
	token: string | undefined;
	fetchImpl?: typeof fetch | undefined;
}
export interface LookupHostContext extends RadarOptions {
	cache?: Cache | undefined;
	waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

export async function radarGet<T>(
	path: string,
	params: Record<string, string | number | undefined>,
	options: RadarOptions,
): Promise<T> {
	if (!options.token) throw new HttpError(503, UNCONFIGURED_MSG);
	const url = new URL(`${RADAR_BASE_URL}${path}`);
	for (const [k, v] of Object.entries(params)) {
		if (v !== undefined) url.searchParams.set(k, String(v));
	}
	const res = await (options.fetchImpl ?? fetch)(url.toString(), {
		headers: { Authorization: `Bearer ${options.token}`, Accept: "application/json" },
		signal: AbortSignal.timeout(10_000),
	});
	const env = (await res.json().catch(() => null)) as {
		success: boolean;
		errors?: { code?: number; message?: string }[];
		result?: T;
	} | null;
	const err = env?.errors?.[0];
	if (!res.ok || !env?.success) {
		const codeStatus = typeof err?.code === "number" ? ERROR_CODE_STATUS.get(err.code) : undefined;
		const status = res.ok ? (codeStatus ?? 502) : res.status;
		throw new HttpError(status, err?.message ?? `Radar request failed (${status})`);
	}
	if (env.result === undefined) throw new HttpError(502, "Radar returned an empty result");
	return env.result;
}

export const ipVersion = (ip: string): 4 | 6 => (ip.includes(":") ? 6 : 4);

export function parseIp(value: string): string | null {
	const parts = IPV4.exec(value)?.slice(1, 5);
	// Reject octal-ambiguous zero-padded octets (`01.1.1.1`) and values > 255.
	if (parts) {
		return parts.some((p) => (p.length > 1 && p.startsWith("0")) || Number(p) > 255)
			? null
			: parts.join(".");
	}
	if (!value.includes(":")) return null;
	try {
		const { hostname } = new URL(`http://[${value}]/`);
		return hostname.startsWith("[") ? hostname.slice(1, -1) : null;
	} catch {
		return null;
	}
}

export function parseHostname(value: string): string | null {
	const hostname = value.toLowerCase().replace(/\.$/, "");
	if (!hostname || hostname.length > 253) return null;
	const labels = hostname.split(".");
	if (labels.length < 2 || !labels.every((label) => HOSTNAME_LABEL.test(label))) return null;
	// All-numeric final label indicates a malformed IPv4 address, not a hostname.
	return /^\d+$/.test(labels.at(-1) ?? "") ? null : hostname;
}

export function parseLookupTarget(segment: string): LookupTarget | null {
	const value = segment.trim();
	if (!value) return null;
	const ip = parseIp(value);
	if (ip) return { kind: "ip", ip };
	const hostname = parseHostname(value);
	return hostname ? { kind: "hostname", hostname } : null;
}

/** Live request metadata from `request.cf` + `CF-Connecting-IP` (zero upstream calls). */
export function buildConnection(ip: string, cf: ConnectionSource) {
	const strings = Object.fromEntries(CF_STRING_KEYS.map((k) => [k, cf[k] ?? null])) as Record<
		CfStringKey,
		string | null
	>;
	// `"T1"` denotes Tor in `request.cf.country`, not an ISO country code.
	if (!strings.country || strings.country === "T1") strings.country = null;
	return {
		ip,
		ipVersion: ip ? ipVersion(ip) : null,
		...strings,
		clientTcpRttMs: cf.clientTcpRtt ?? null,
		asn: cf.asn ?? null,
		isEUCountry: cf.isEUCountry === "1",
	};
}

export type Connection = ReturnType<typeof buildConnection>;
export const readConnection = (req: Request): Connection =>
	buildConnection(req.headers.get("CF-Connecting-IP") ?? "", (req.cf ?? {}) as ConnectionSource);

type RadarIp = Partial<
	Record<"ip" | "location" | "locationName" | "asnName" | "asnOrgName" | "asnLocation", string>
> & { asn?: number };
type RadarAsn = {
	confidenceLevel?: number;
	source?: string;
	website?: string;
	related?: { asn?: number; name?: string }[];
	estimatedUsers?: { estimatedUsers?: number };
};

/** Country-granular Radar IP profile; `detail: true` adds `/entities/asns/ip` in parallel. */
async function lookupIpProfile(
	ip: string,
	options: RadarOptions & { detail?: boolean | undefined },
) {
	const [entity, asnEntity] = await Promise.all([
		radarGet<{ ip?: RadarIp }>("/entities/ip", { ip }, options),
		options.detail ? radarGet<{ asn?: RadarAsn }>("/entities/asns/ip", { ip }, options) : null,
	]);
	const src = entity.ip ?? {};
	const resolvedIp = src.ip ?? ip;
	const asn = asnEntity?.asn;
	return {
		ip: resolvedIp,
		ipVersion: ipVersion(resolvedIp),
		country: src.location ?? null,
		countryName: src.locationName ?? null,
		asn: src.asn ?? null,
		asnName: src.asnName ?? null,
		asnOrgName: src.asnOrgName ?? null,
		asnCountry: src.asnLocation ?? null,
		detail: asn
			? {
					registry: asn.source ?? null,
					website: asn.website ?? null,
					estimatedUsers: asn.estimatedUsers?.estimatedUsers ?? null,
					confidenceLevel: asn.confidenceLevel ?? null,
					relatedAsns: (asn.related ?? []).flatMap((e) =>
						e.asn !== undefined ? [{ asn: e.asn, name: e.name ?? null }] : [],
					),
				}
			: null,
	};
}

export type IpProfile = Awaited<ReturnType<typeof lookupIpProfile>>;

/** Direct DoH to 1.1.1.1 — Radar has no live DNS resolver endpoint. */
async function resolveHostname(hostname: string, fetchImpl: typeof fetch = fetch) {
	const answers = await Promise.all(
		DOH_TYPES.map(async ([type, num]) => {
			const res = await fetchImpl(
				`https://1.1.1.1/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`,
				{ headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(10_000) },
			);
			if (!res.ok) return [];
			const body = (await res.json().catch(() => null)) as {
				Answer?: { type?: number; data?: string }[];
			} | null;
			return (body?.Answer ?? [])
				.filter(
					(a): a is { type: number; data: string } => a.type === num && typeof a.data === "string",
				)
				.map((a) => a.data);
		}),
	);
	return [...new Set(answers.flat())];
}

const formatResponse = (
	asJson: boolean,
	data: unknown,
	renderText: () => string,
	headers: Record<string, string>,
	status = 200,
) =>
	new Response(asJson ? `${JSON.stringify(data, null, 2)}\n` : renderText(), {
		status,
		headers: {
			"Content-Type": asJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
			...headers,
		},
	});

export async function handleLookupHostRequest(
	request: Request,
	context: LookupHostContext,
): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("Method not allowed\n", {
			status: 405,
			headers: { ...TEXT_HEADERS, Allow: "GET, HEAD" },
		});
	}

	const url = new URL(request.url);
	const usage = () =>
		new Response(render.USAGE, {
			status: 400,
			headers: { ...TEXT_HEADERS, "Cache-Control": "no-store" },
		});
	const segments = routeSegments(url.pathname);
	if (!segments || segments.length > 1) return usage();
	if (segments[0] === "robots.txt") {
		return new Response("User-agent: *\nDisallow: /\n", { headers: TEXT_HEADERS });
	}

	const format = render.negotiateFormat(url, request.headers);
	const detail = render.wantsDetail(url);
	const segment = segments[0];

	if (segment === undefined || segment === "json") {
		if (format === "html") return Response.redirect(TOOL_PAGE_URL, 302);
		// A Connection describes one caller, so it is never cached or stored.
		const conn = readConnection(request);
		return formatResponse(
			format === "json" || segment === "json",
			conn,
			() => (detail ? render.renderConnectionTable(conn) : render.renderConnectionLine(conn)),
			{ "Cache-Control": "no-store" },
		);
	}

	let decoded: string | null = null;
	try {
		decoded = decodeURIComponent(segment);
	} catch {}
	const target = decoded ? parseLookupTarget(decoded) : null;
	if (!target) return usage();
	if (format === "html") {
		const value = target.kind === "ip" ? target.ip : target.hostname;
		return Response.redirect(`${TOOL_PAGE_URL}/${encodeURIComponent(value)}`, 302);
	}

	return lookupResponse(request, target, format === "json", detail, context);
}

/** Shared cached lookup response for the curl host and the network page. */
export async function lookupResponse(
	request: Request,
	target: LookupTarget,
	asJson: boolean,
	detail: boolean,
	context: LookupHostContext,
): Promise<Response> {
	// Rebuild cache key from parsed target so equivalent paths/query strings share one entry.
	const key = new URL(`/${target.kind === "ip" ? target.ip : target.hostname}`, request.url);
	if (asJson) key.searchParams.set("format", "json");
	if (detail) key.searchParams.set("detail", "1");

	return withEdgeCache(
		key.toString(),
		async () => {
			try {
				const opts = { token: context.token, fetchImpl: context.fetchImpl, detail };
				const okHeaders = { "Cache-Control": "public, max-age=86400", ...CORS_HEADERS };
				if (target.kind === "ip") {
					const profile = await lookupIpProfile(target.ip, opts);
					return formatResponse(
						asJson,
						profile,
						() => (detail ? render.renderProfileTable(profile) : render.renderProfileLine(profile)),
						okHeaders,
					);
				}
				const addresses = (await resolveHostname(target.hostname, context.fetchImpl)).slice(0, 4);
				const profiles = await Promise.all(addresses.map((ip) => lookupIpProfile(ip, opts)));
				return formatResponse(
					asJson,
					{ hostname: target.hostname, addresses, profiles },
					() => render.renderHostnameText(target.hostname, profiles, detail),
					okHeaders,
				);
			} catch (error) {
				// Surface Radar errors directly without retries to protect the undocumented budget.
				const err = error instanceof HttpError ? error : new HttpError(502, "Lookup failed");
				const headers = {
					"Cache-Control": "no-store",
					...CORS_HEADERS,
					...(err.status === 429 ? { "Retry-After": "60" } : {}),
				};
				return formatResponse(
					asJson,
					{ error: err.message },
					() => `${err.message}\n`,
					headers,
					err.status,
				);
			}
		},
		{ cache: context.cache, waitUntil: context.waitUntil },
	);
}
