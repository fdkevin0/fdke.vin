export const prerender = false;

import { queryBocRateHistory } from "@/lib/api/exchange/boc";
import { apiRoute, HttpError, json, withEdgeCache } from "@/lib/api/http";

export const GET = apiRoute("exchange.rates", "Failed to load BOC rates from DB", ({ url }) => {
	const currency = url.searchParams.get("currency")?.trim().toUpperCase();
	if (!currency) throw new HttpError(400, "Currency is required");

	const rawLimit = url.searchParams.get("limit");
	const limit = rawLimit === null ? 30 : Number(rawLimit);
	if (!Number.isInteger(limit) || limit <= 0) throw new HttpError(400, "Invalid limit");

	const cacheUrl = new URL(`${url.origin}${url.pathname}`);
	cacheUrl.searchParams.set("currency", currency);
	cacheUrl.searchParams.set("limit", String(limit));

	return withEdgeCache(cacheUrl.toString(), async () => {
		const result = await queryBocRateHistory(currency, limit);
		if (result.length === 0) throw new HttpError(404, `No rate found for ${currency}`);
		return json(result, { headers: { "Cache-Control": "public, max-age=300" } });
	});
});
