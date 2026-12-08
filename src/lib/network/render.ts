import Negotiator from "negotiator";
import type { Connection } from "@/lib/network/connection";
import type { IpProfile } from "@/lib/network/profile";

export type ResponseFormat = "text" | "json" | "html";

const FORMAT_BY_MEDIA: Record<string, ResponseFormat> = {
	"text/plain": "text",
	"text/html": "html",
	"application/json": "json",
};
const COUNTRY_CODE = /^[A-Za-z]{2}$/;
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

type Row = [string, string | null | undefined];
const presentRows = (rows: Row[]) =>
	rows.filter((row): row is [string, string] => row[1] != null && row[1] !== "");
const formatAsn = (asn: number | null, name: string | null) =>
	asn === null ? name : name ? `AS${asn} ${name}` : `AS${asn}`;
const profileParts = (p: IpProfile) =>
	[p.asn === null ? null : `AS${p.asn}`, p.asnName, p.country].filter((v): v is string =>
		Boolean(v),
	);

function detailRows(address: Connection | IpProfile, includeColo = false): [string, string][] {
	const conn = "colo" in address ? address : null;
	const prof = "detail" in address ? address : null;
	const detail = prof?.detail;
	return presentRows([
		["Timezone", conn?.timezone],
		["ASN", formatAsn(address.asn, conn?.asOrganization ?? prof?.asnName ?? null)],
		["Org", prof?.asnOrgName],
		...(includeColo ? ([["Colo", conn?.colo]] as Row[]) : []),
		["Protocol", conn?.httpProtocol],
		["TLS", conn?.tlsVersion],
		["RTT", conn?.clientTcpRttMs != null ? `${conn.clientTcpRttMs} ms` : null],
		["Registry", detail?.registry],
		["Website", detail?.website],
		["Est. users", detail?.estimatedUsers?.toLocaleString("en-US")],
		["Related", detail?.relatedAsns.map((e) => `AS${e.asn}`).join(", ")],
	]);
}

function renderTable(
	address: Connection | IpProfile,
	location: string | null,
	includeColo: boolean,
) {
	const rows = presentRows([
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
	const loc = [conn?.city, conn?.region, prof?.countryName ?? countryName(address.country)]
		.filter(Boolean)
		.join(", ");
	const identity = [
		address.ipVersion ? `IPv${address.ipVersion}` : null,
		loc ? [countryFlag(address.country), loc].filter(Boolean).join(" ") : null,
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
		? new Negotiator({ headers: { accept } }).mediaType(Object.keys(FORMAT_BY_MEDIA))
		: undefined;
	return (matched && FORMAT_BY_MEDIA[matched]) || "text";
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
		.map((p) => {
			if (detail) return renderProfileTable(p);
			const parts = profileParts(p);
			return parts.length ? `  ${parts.join("  ")}\n` : "  (no Radar data)\n";
		})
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

export const countryName = (code: string | null): string | null =>
	!code || !COUNTRY_CODE.test(code) ? code : (regionNames.of(code) ?? code);
export const countryFlag = (code: string | null): string =>
	!code || !COUNTRY_CODE.test(code)
		? ""
		: String.fromCodePoint(...[...code.toUpperCase()].map((c) => 127397 + c.charCodeAt(0)));
