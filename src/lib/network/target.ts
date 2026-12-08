export type LookupTarget = { kind: "ip"; ip: string } | { kind: "hostname"; hostname: string };

/** Dotted-quad only; avoids URL parser shorthand expansion (`1.1` → `1.0.0.1`). */
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HOSTNAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function parseIpv4(value: string): string | null {
	const parts = IPV4.exec(value)?.slice(1, 5);
	// Reject octal-ambiguous zero-padded octets (`01.1.1.1`) and values > 255.
	if (!parts || parts.some((p) => (p.length > 1 && p.startsWith("0")) || Number(p) > 255)) {
		return null;
	}
	return parts.join(".");
}

/** Delegate RFC 4291 / 5952 parsing and compression to the URL parser. */
export function parseIpv6(value: string): string | null {
	if (!value.includes(":")) return null;
	try {
		const { hostname } = new URL(`http://[${value}]/`);
		return hostname.startsWith("[") ? hostname.slice(1, -1) : null;
	} catch {
		return null;
	}
}

export const parseIp = (value: string): string | null => parseIpv4(value) ?? parseIpv6(value);
export const ipVersion = (ip: string): 4 | 6 => (ip.includes(":") ? 6 : 4);

export function parseHostname(value: string): string | null {
	const hostname = value.toLowerCase().replace(/\.$/, "");
	if (!hostname || hostname.length > 253) return null;
	const labels = hostname.split(".");
	if (labels.length < 2 || !labels.every((label) => HOSTNAME_LABEL.test(label))) return null;
	// All-numeric final label indicates a malformed IPv4 address, not a hostname.
	return /^\d+$/.test(labels[labels.length - 1] ?? "") ? null : hostname;
}

export function parseLookupTarget(segment: string): LookupTarget | null {
	const value = segment.trim();
	if (!value) return null;
	const ip = parseIp(value);
	if (ip) return { kind: "ip", ip };
	const hostname = parseHostname(value);
	return hostname ? { kind: "hostname", hostname } : null;
}
