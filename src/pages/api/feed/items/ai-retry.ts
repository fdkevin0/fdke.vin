export const prerender = false;

import { authRoute } from "@/lib/api/http";
import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";
import { countFailedFeedItemsForAiRetry, retryFailedFeedItemsAi } from "@/lib/feed/storage";

export const GET = authRoute(
	"feed.items.ai-retry.count",
	"Failed to load AI retry status",
	async () => {
		const env = await requireCloudflareEnv("DATABASE");
		return { failedCount: await countFailedFeedItemsForAiRetry(env) };
	},
);

export const POST = authRoute(
	"feed.items.ai-retry.enqueue",
	"Failed to retry AI items",
	async () => {
		const env = await requireCloudflareEnv("DATABASE", "RSS_AI_QUEUE");
		return { retriedCount: await retryFailedFeedItemsAi(env) };
	},
	{ status: 202 },
);
