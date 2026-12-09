export const prerender = false;

import { env, waitUntil } from "cloudflare:workers";
import { apiRoute, HttpError } from "@/lib/api/http";

const MEDIA_CACHE_CONTROL = "public, max-age=31536000, immutable";
const stripWeak = (tag: string) => tag.trim().replace(/^W\//, "");
const etagMatches = (header: string, etag: string) =>
	header.split(",").some((p) => p.trim() === "*" || stripWeak(p) === stripWeak(etag));
const notModified = (etag: string) =>
	new Response(null, {
		status: 304,
		headers: { ETag: etag, "Cache-Control": MEDIA_CACHE_CONTROL },
	});

export const GET = apiRoute(
	"ap.media",
	"Failed to fetch media",
	async ({ params, request, url }) => {
		const key = params.key?.trim();
		if (!key) throw new HttpError(400, "Media key is required");

		const cache = (globalThis.caches as unknown as { default?: Cache } | undefined)?.default;
		const cacheKey = new Request(`${url.origin}${url.pathname}`, { method: "GET" });
		const cached = await cache?.match(cacheKey);
		if (cached) {
			const ifNoneMatch = request.headers.get("If-None-Match");
			const cachedEtag = cached.headers.get("ETag");
			if (ifNoneMatch && cachedEtag && etagMatches(ifNoneMatch, cachedEtag)) {
				await cached.body?.cancel();
				return notModified(cachedEtag);
			}
			return cached;
		}

		const object = await env.AP_BUCKET.get(key, { onlyIf: request.headers });
		if (!object) throw new HttpError(404, "Media not found");
		if (!("body" in object)) return notModified(object.httpEtag);

		const headers = new Headers();
		object.writeHttpMetadata(headers);
		headers.set("ETag", object.httpEtag);
		headers.set("Cache-Control", MEDIA_CACHE_CONTROL);
		if (!headers.has("Content-Type")) headers.set("Content-Type", "application/octet-stream");

		const response = new Response(object.body, { headers });
		if (cache) waitUntil(cache.put(cacheKey, response.clone()));
		return response;
	},
);
