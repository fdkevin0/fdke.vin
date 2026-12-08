export const prerender = false;

import { apiRoute } from "@/lib/api/http";
import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";
import { listVisibleFeedItems } from "@/lib/feed/storage";

export const GET = apiRoute("reading.list", "Failed to load reading", async () => {
	const env = await requireCloudflareEnv("DATABASE");
	return { items: await listVisibleFeedItems(env) };
});
