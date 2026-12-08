export const prerender = false;

import { authRoute } from "@/lib/api/http";
import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";
import { triggerFeedRun } from "@/lib/feed/coordinator";

export const POST = authRoute(
	"feed.sync",
	"Failed to trigger feed sync",
	async (_ctx, user) => {
		const env = await requireCloudflareEnv("FEED_COORDINATOR");
		return { run: await triggerFeedRun(env, "manual", user.email) };
	},
	{ status: 202 },
);
