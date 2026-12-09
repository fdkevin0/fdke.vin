export const prerender = false;

import { env } from "cloudflare:workers";
import { listBocCurrencies, queryBocRateHistory } from "@/lib/api/exchange/poll";
import { apiRoute, HttpError, withEdgeCache } from "@/lib/api/http";

export const GET = apiRoute("exchange", "Failed to load BOC data from DB", ({ params, url }) => {
	if (params.action === "currencies") {
		return withEdgeCache(`${url.origin}${url.pathname}`, async () =>
			Response.json(await listBocCurrencies(env.DATABASE), {
				headers: { "Cache-Control": "public, max-age=3600" },
			}),
		);
	}
	if (params.action !== "rates") throw new HttpError(404, "Not found");

	const currency = url.searchParams.get("currency")?.trim().toUpperCase();
	if (!currency) throw new HttpError(400, "Currency is required");

	const rawLimit = url.searchParams.get("limit");
	const limit = rawLimit === null ? 30 : Number(rawLimit);
	if (!Number.isInteger(limit) || limit <= 0) throw new HttpError(400, "Invalid limit");

	const cacheUrl = new URL(`${url.origin}${url.pathname}`);
	cacheUrl.searchParams.set("currency", currency);
	cacheUrl.searchParams.set("limit", String(limit));

	return withEdgeCache(cacheUrl.toString(), async () => {
		const result = await queryBocRateHistory(env.DATABASE, currency, limit);
		if (result.length === 0) throw new HttpError(404, `No rate found for ${currency}`);
		return Response.json(result, { headers: { "Cache-Control": "public, max-age=300" } });
	});
});
