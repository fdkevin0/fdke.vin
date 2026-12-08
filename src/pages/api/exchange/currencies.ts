export const prerender = false;

import { listBocCurrencies } from "@/lib/api/exchange/boc";
import { apiRoute, json, withEdgeCache } from "@/lib/api/http";

export const GET = apiRoute(
	"exchange.currencies",
	"Failed to load BOC currencies from DB",
	({ url }) =>
		withEdgeCache(`${url.origin}${url.pathname}`, async () =>
			json(await listBocCurrencies(), {
				headers: { "Cache-Control": "public, max-age=3600" },
			}),
		),
);
