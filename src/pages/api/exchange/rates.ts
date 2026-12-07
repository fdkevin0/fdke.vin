export const prerender = false;

import type { APIRoute } from "astro";
import { queryBocRateHistory } from "@/lib/api/exchange/boc";
import { getErrorMessage, json, jsonError, logApiError } from "@/lib/api/http";
import { getEdgeCache, runInBackground } from "@/lib/cloudflare-runtime";

const RATES_CACHE_CONTROL = "public, max-age=300";

export const GET: APIRoute = async ({ url }) => {
	const currency = url.searchParams.get("currency")?.trim();
	if (!currency) return jsonError(400, "Currency is required");
	const rawLimit = url.searchParams.get("limit");
	const limit = rawLimit === null ? 30 : Number(rawLimit);
	if (!Number.isInteger(limit) || limit <= 0) return jsonError(400, "Invalid limit");

	const normalizedCurrency = currency.toUpperCase();
	const cache = getEdgeCache();
	const cacheUrl = new URL(`${url.origin}${url.pathname}`);
	cacheUrl.searchParams.set("currency", normalizedCurrency);
	cacheUrl.searchParams.set("limit", String(limit));
	const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });

	try {
		const cached = await cache?.match(cacheKey);
		if (cached) return cached;

		const result = await queryBocRateHistory(normalizedCurrency, limit);
		if (result.length === 0) {
			return jsonError(404, `No rate found for ${normalizedCurrency}`);
		}

		const response = json(result, {
			headers: { "Cache-Control": RATES_CACHE_CONTROL },
		});
		if (cache) {
			await runInBackground(cache.put(cacheKey, response.clone()));
		}
		return response;
	} catch (error) {
		logApiError("exchange.rates", error, { currency: normalizedCurrency, limit });
		return jsonError(500, getErrorMessage(error, "Failed to load BOC rates from DB"));
	}
};
