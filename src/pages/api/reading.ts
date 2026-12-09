export const prerender = false;

import { env } from "cloudflare:workers";
import { apiRoute } from "@/lib/api/http";
import { listVisibleFeedItems } from "@/lib/feed/storage";

export const GET = apiRoute("reading.list", "Failed to load reading", async () => ({
	items: await listVisibleFeedItems(env),
}));
