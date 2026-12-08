export const prerender = false;

import { authRoute, HttpError } from "@/lib/api/http";
import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";
import { readFeedSourceInput } from "@/lib/feed/request";
import { deleteFeedSource, updateFeedSource } from "@/lib/feed/storage";

export const PATCH = authRoute(
	"feed.sources.update",
	"Failed to update feed source",
	async ({ params, request }, user) => {
		const id = params.id;
		if (!id) throw new HttpError(400, "Feed id is required");

		const input = await readFeedSourceInput(request);
		if (input instanceof Response) return input;

		const env = await requireCloudflareEnv("DATABASE");
		const feed = await updateFeedSource(env, id, input, user);
		if (!feed) throw new HttpError(404, "Feed source not found");
		return { feed };
	},
);

export const DELETE = authRoute(
	"feed.sources.delete",
	"Failed to delete feed source",
	async ({ params }) => {
		const id = params.id;
		if (!id) throw new HttpError(400, "Feed id is required");

		const env = await requireCloudflareEnv("DATABASE");
		if (!(await deleteFeedSource(env, id))) {
			throw new HttpError(404, "Feed source not found");
		}
		return { ok: true };
	},
);
