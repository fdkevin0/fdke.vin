import { ipVersion } from "@/lib/network/target";

const STRING_KEYS = [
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

type CfStringKey = (typeof STRING_KEYS)[number];

/** Live request metadata from `request.cf` + `CF-Connecting-IP` (zero upstream calls). */
export type Connection = Record<CfStringKey, string | null> & {
	ip: string;
	ipVersion: 4 | 6 | null;
	clientTcpRttMs: number | null;
	asn: number | null;
	isEUCountry: boolean;
};

export type ConnectionSource = Partial<
	Record<CfStringKey | "isEUCountry", string | undefined> &
		Record<"clientTcpRtt" | "asn", number | undefined>
>;

export const readConnection = (req: Request): Connection =>
	buildConnection(req.headers.get("CF-Connecting-IP") ?? "", (req.cf ?? {}) as ConnectionSource);

export function buildConnection(ip: string, cf: ConnectionSource): Connection {
	const strings = Object.fromEntries(STRING_KEYS.map((k) => [k, cf[k] ?? null])) as Record<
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
