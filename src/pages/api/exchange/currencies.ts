export const prerender = false;

import type { APIRoute } from "astro";
import { listBocCurrencies } from "@/lib/api/exchange/boc";
import { getErrorMessage, json, jsonError, logApiError } from "@/lib/api/http";
import { getEdgeCache, runInBackground } from "@/lib/cloudflare-runtime";

const CURRENCIES_CACHE_CONTROL = "public, max-age=3600";

export const GET: APIRoute = async ({ url }) => {
	const cache = getEdgeCache();
	const cacheKey = new Request(`${url.origin}${url.pathname}`, { method: "GET" });

	try {
		const cached = await cache?.match(cacheKey);
		if (cached) return cached;

		const currencies = await listBocCurrencies();
		const response = json(currencies, {
			headers: { "Cache-Control": CURRENCIES_CACHE_CONTROL },
		});
		if (cache) {
			await runInBackground(cache.put(cacheKey, response.clone()));
		}
		return response;
	} catch (error) {
		logApiError("exchange.currencies", error);
		return jsonError(500, getErrorMessage(error, "Failed to load BOC currencies from DB"));
	}
};
