export const prerender = false;

import { authRoute } from "@/lib/api/http";
import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";
import { createAndEnqueueFeedSource } from "@/lib/feed/ingest";
import { readCreateFeedSourceInput } from "@/lib/feed/request";
import { listFeedSources } from "@/lib/feed/storage";

export const GET = authRoute("feed.sources.list", "Failed to list feed sources", async () => {
	const env = await requireCloudflareEnv("DATABASE");
	return { feeds: await listFeedSources(env) };
});

export const POST = authRoute(
	"feed.sources.create",
	"Failed to create feed source",
	async ({ request }, user) => {
		const input = await readCreateFeedSourceInput(request);
		if (input instanceof Response) return input;

		const env = await requireCloudflareEnv("DATABASE", "RSS_FETCH_QUEUE");
		return { feed: await createAndEnqueueFeedSource(env, input, user) };
	},
	{ status: 201 },
);
