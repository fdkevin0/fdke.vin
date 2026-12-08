import { type RadarOptions, radarGet } from "@/lib/network/radar";
import { ipVersion } from "@/lib/network/target";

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

export type IpProfile = Awaited<ReturnType<typeof lookupIpProfile>>;

/** Country-granular Radar IP profile; `detail: true` adds `/entities/asns/ip` in parallel. */
export async function lookupIpProfile(
	ip: string,
	options: RadarOptions & { detail?: boolean | undefined },
) {
	const opts: RadarOptions = { token: options.token, fetchImpl: options.fetchImpl };
	const [entity, asnEntity] = await Promise.all([
		radarGet<{ ip?: RadarIp }>("/entities/ip", { ip }, opts),
		options.detail ? radarGet<{ asn?: RadarAsn }>("/entities/asns/ip", { ip }, opts) : null,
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
