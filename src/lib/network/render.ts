import Negotiator from "negotiator";
import type { Connection, IpProfile } from "@/lib/network/handler";

export type ResponseFormat = "text" | "json" | "html";

const FORMAT_BY_MEDIA = new Map<string, ResponseFormat>([
	["text/plain", "text"],
	["text/html", "html"],
	["application/json", "json"],
]);
const MEDIA_TYPES = [...FORMAT_BY_MEDIA.keys()];
const COUNTRY_CODE = /^[A-Za-z]{2}$/;
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

type Row = [string, string | null | undefined];
const present = (rows: Row[]) =>
	rows.filter((r): r is [string, string] => r[1] != null && r[1] !== "");
const formatAsn = (asn: number | null, name: string | null) =>
	asn === null ? name : name ? `AS${asn} ${name}` : `AS${asn}`;
const profileParts = (p: IpProfile) =>
	[p.asn === null ? null : `AS${p.asn}`, p.asnName, p.country].filter((v): v is string =>
		Boolean(v),
	);

function detailRows(address: Connection | IpProfile, includeColo = false): [string, string][] {
	const conn = "colo" in address ? address : null;
	const prof = "detail" in address ? address : null;
	const d = prof?.detail;
	return present([
		["Timezone", conn?.timezone],
		["ASN", formatAsn(address.asn, conn?.asOrganization ?? prof?.asnName ?? null)],
		["Org", prof?.asnOrgName],
		...(includeColo ? ([["Colo", conn?.colo]] as Row[]) : []),
		["Protocol", conn?.httpProtocol],
		["TLS", conn?.tlsVersion],
		["RTT", conn?.clientTcpRttMs != null ? `${conn.clientTcpRttMs} ms` : null],
		["Registry", d?.registry],
		["Website", d?.website],
		["Est. users", d?.estimatedUsers?.toLocaleString("en-US")],
		["Related", d?.relatedAsns.map((e) => `AS${e.asn}`).join(", ")],
	]);
}

function renderTable(
	address: Connection | IpProfile,
	location: string | null,
	includeColo: boolean,
) {
	const rows = present([
		["IP", address.ip],
		["Version", address.ipVersion ? `IPv${address.ipVersion}` : null],
		["Location", location],
		...detailRows(address, includeColo),
	]);
	if (rows.length === 0) return "";
	const width = Math.max(...rows.map(([label]) => label.length));
	return `${rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join("\n")}\n`;
}

/** One address card for live connections and Radar profiles; absent fields stay absent. */
export function addressView(address: Connection | IpProfile) {
	const conn = "colo" in address ? address : null;
	const prof = "detail" in address ? address : null;
	const cc = address.country && COUNTRY_CODE.test(address.country) ? address.country : null;
	const flag = cc
		? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 127397 + c.charCodeAt(0)))
		: "";
	const loc = [
		conn?.city,
		conn?.region,
		prof?.countryName ?? (cc ? regionNames.of(cc) : address.country),
	]
		.filter(Boolean)
		.join(", ");
	const identity = [
		address.ipVersion ? `IPv${address.ipVersion}` : null,
		loc ? [flag, loc].filter(Boolean).join(" ") : null,
		conn?.colo ? `via ${conn.colo}` : null,
	]
		.filter(Boolean)
		.join(" · ");
	return { ip: address.ip, identity, rows: detailRows(address) };
}

/** Negotiate format from `?format=` override or `Accept` header (never User-Agent). */
export function negotiateFormat(url: URL, headers: Headers): ResponseFormat {
	const req = url.searchParams.get("format")?.toLowerCase();
	if (req === "json" || req === "text" || req === "html") return req;
	const accept = headers.get("Accept");
	const matched = accept
		? new Negotiator({ headers: { accept } }).mediaType(MEDIA_TYPES)
		: undefined;
	return (matched ? FORMAT_BY_MEDIA.get(matched) : undefined) ?? "text";
}

export const wantsDetail = (url: URL) =>
	!["0", "false", null].includes(url.searchParams.get("detail"));
export const renderConnectionLine = (c: Connection) => `${c.ip}\n`;
export const renderConnectionTable = (c: Connection) =>
	renderTable(c, [c.city, c.region, c.country].filter(Boolean).join(", ") || null, true);
export const renderProfileLine = (p: IpProfile) => `${[p.ip, ...profileParts(p)].join("  ")}\n`;
export const renderProfileTable = (p: IpProfile) =>
	renderTable(p, [p.country, p.countryName].filter(Boolean).join(" ") || null, false);

export function renderHostnameText(hostname: string, profiles: IpProfile[], detail: boolean) {
	if (profiles.length === 0) return `${hostname} → no A or AAAA records\n`;
	const pad = " ".repeat(hostname.length + 3);
	const head = profiles.map((p, i) => `${i ? pad : `${hostname} → `}${p.ip}`).join("\n");
	const body = profiles
		.map((p) =>
			detail
				? renderProfileTable(p)
				: profileParts(p).length
					? `  ${profileParts(p).join("  ")}\n`
					: "  (no Radar data)\n",
		)
		.join("\n");
	return `${head}\n${body}`;
}

export const USAGE = `ip.fdke.vin — what the internet sees

  curl ip.fdke.vin                 your address
  curl ip.fdke.vin/json            your connection, as JSON
  curl ip.fdke.vin?detail=1        your connection, in full
  curl ip.fdke.vin/1.1.1.1         look up an address
  curl ip.fdke.vin/github.com      resolve, then look up
  curl ip.fdke.vin/1.1.1.1?detail=1

Add ?format=json to any of the above.
`;
