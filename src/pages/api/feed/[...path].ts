export const prerender = false;

import { env } from "cloudflare:workers";
import { authRoute, HttpError, jsonNoStore, readJson, routeSegments } from "@/lib/api/http";
import { triggerFeedRun } from "@/lib/feed/coordinator";
import { readBoundedText } from "@/lib/feed/extractor";
import { createAndEnqueueFeedSource, importOpmlFeeds, MAX_OPML_BYTES } from "@/lib/feed/ingest";
import { createFeedSourceSchema, feedSourceSchema } from "@/lib/feed/request";
import {
	countFailedFeedItemsForAiRetry,
	deleteFeedSource,
	listFeedSources,
	retryFailedFeedItemsAi,
	updateFeedSource,
} from "@/lib/feed/storage";

const feedSegments = (pathname: string) => {
	const segs = routeSegments(pathname, "/api/feed");
	if (!segs) throw new HttpError(404, "Not found");
	return segs;
};

const sourceId = (pathname: string) => {
	const segs = feedSegments(pathname);
	if (segs.length !== 2 || segs[0] !== "sources" || !segs[1]) throw new HttpError(404, "Not found");
	return segs[1];
};

export const GET = authRoute("feed.get", "Failed to load feed data", async ({ url }) => {
	const key = feedSegments(url.pathname).join("/");
	if (key === "sources") return { feeds: await listFeedSources(env) };
	if (key === "items/ai-retry") return { failedCount: await countFailedFeedItemsForAiRetry(env) };
	throw new HttpError(404, "Not found");
});

export const POST = authRoute(
	"feed.post",
	"Failed to process feed request",
	async ({ url, request }, user) => {
		const key = feedSegments(url.pathname).join("/");
		if (key === "sources") {
			const input = await readJson(request, createFeedSourceSchema);
			return input instanceof Response
				? input
				: jsonNoStore(
						{ feed: await createAndEnqueueFeedSource(env, input, user) },
						{ status: 201 },
					);
		}
		if (key === "sync") {
			return jsonNoStore({ run: await triggerFeedRun(env, "manual", user.email) }, { status: 202 });
		}
		if (key === "import-opml") {
			return importOpmlFeeds(
				env,
				await readBoundedText(request, MAX_OPML_BYTES, "OPML file", 413),
				user,
			);
		}
		if (key === "items/ai-retry") {
			return jsonNoStore({ retriedCount: await retryFailedFeedItemsAi(env) }, { status: 202 });
		}
		throw new HttpError(404, "Not found");
	},
);

export const PATCH = authRoute(
	"feed.sources.update",
	"Failed to update feed source",
	async ({ url, request }, user) => {
		const id = sourceId(url.pathname);
		const input = await readJson(request, feedSourceSchema);
		if (input instanceof Response) return input;
		const feed = await updateFeedSource(env, id, input, user);
		if (!feed) throw new HttpError(404, "Feed source not found");
		return { feed };
	},
);

export const DELETE = authRoute(
	"feed.sources.delete",
	"Failed to delete feed source",
	async ({ url }) => {
		if (!(await deleteFeedSource(env, sourceId(url.pathname)))) {
			throw new HttpError(404, "Feed source not found");
		}
		return { ok: true };
	},
);
