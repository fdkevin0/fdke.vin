import { env } from "cloudflare:workers";
import { apiRoute, json, jsonError, withEdgeCache } from "@/lib/api/http";
import { fetchAdoption, fetchHealth, fetchRankings, fetchRouting } from "@/lib/network/datasets";
import type { RadarOptions } from "@/lib/network/radar";

export const prerender = false;

const country = (url: URL) => {
	const cc = url.searchParams.get("cc")?.toUpperCase();
	return cc && /^[A-Z]{2}$/.test(cc) ? cc : null;
};

const GROUPS: Record<string, [number, (o: RadarOptions, url: URL) => Promise<unknown>]> = {
	adoption: [3600, (o, url) => fetchAdoption(country(url), o)],
	health: [900, (o) => fetchHealth(o)],
	rankings: [3600, (o, url) => fetchRankings(country(url), o)],
	routing: [900, (o) => fetchRouting(o)],
};

export const GET = apiRoute("network", "Failed to load network data", async ({ params, url }) => {
	const entry = params.group && Object.hasOwn(GROUPS, params.group) ? GROUPS[params.group] : null;
	if (!entry) return jsonError(404, "Not found");
	const [maxAge, read] = entry;
	return withEdgeCache(url.toString(), async () =>
		json(await read({ token: env.RADAR_API_TOKEN }, url), {
			headers: { "Cache-Control": `public, max-age=${maxAge}` },
		}),
	);
});
