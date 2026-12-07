export const prerender = false;

import type { APIRoute } from "astro";
import { getErrorMessage, jsonError, logApiError } from "@/lib/api/http";
import { getEdgeCache, requireCloudflareEnv, runInBackground } from "@/lib/cloudflare-runtime";

const MEDIA_CACHE_CONTROL = "public, max-age=31536000, immutable";

function etagMatches(ifNoneMatch: string, etag: string): boolean {
	const normalized = etag.replace(/^W\//, "");
	return ifNoneMatch.split(",").some((part) => {
		const candidate = part.trim();
		return candidate === "*" || candidate.replace(/^W\//, "") === normalized;
	});
}

function notModifiedResponse(etag: string): Response {
	return new Response(null, {
		status: 304,
		headers: {
			ETag: etag,
			"Cache-Control": MEDIA_CACHE_CONTROL,
		},
	});
}

/**
 * Serve a Note media attachment or proxied avatar stored in R2 (AP_BUCKET).
 * Objects are content-addressed and immutable, so we cache them at the edge
 * and honor conditional `If-None-Match` requests with `304 Not Modified`.
 */
export const GET: APIRoute = async ({ params, request, url }) => {
	const key = params.key?.trim();
	if (!key) {
		return jsonError(400, "Media key is required");
	}

	const cache = getEdgeCache();
	const cacheKey = new Request(`${url.origin}${url.pathname}`, { method: "GET" });
	const ifNoneMatch = request.headers.get("If-None-Match");

	try {
		const cached = await cache?.match(cacheKey);
		if (cached) {
			const cachedEtag = cached.headers.get("ETag");
			if (ifNoneMatch && cachedEtag && etagMatches(ifNoneMatch, cachedEtag)) {
				await cached.body?.cancel();
				return notModifiedResponse(cachedEtag);
			}
			return cached;
		}

		const env = await requireCloudflareEnv("AP_BUCKET");
		const object = await env.AP_BUCKET.get(key, { onlyIf: request.headers });
		if (!object) {
			return jsonError(404, "Media not found");
		}
		if (!("body" in object)) {
			return notModifiedResponse(object.httpEtag);
		}

		const headers = new Headers();
		object.writeHttpMetadata(headers);
		headers.set("ETag", object.httpEtag);
		headers.set("Cache-Control", MEDIA_CACHE_CONTROL);
		if (!headers.has("Content-Type")) {
			headers.set("Content-Type", "application/octet-stream");
		}

		const response = new Response(object.body, { headers });
		if (cache) {
			await runInBackground(cache.put(cacheKey, response.clone()));
		}
		return response;
	} catch (error) {
		logApiError("ap.media", error, { key });
		return jsonError(500, getErrorMessage(error, "Failed to fetch media"));
	}
};
