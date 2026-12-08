export const prerender = false;

import { authRoute } from "@/lib/api/http";
import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";
import { readBoundedText } from "@/lib/feed/extractor";
import { importOpmlFeeds, MAX_OPML_BYTES } from "@/lib/feed/ingest";

export const POST = authRoute(
	"feed.import-opml",
	"Failed to import OPML",
	async ({ request }, user) => {
		const xml = await readBoundedText(request, MAX_OPML_BYTES, "OPML file", 413);
		const env = await requireCloudflareEnv("DATABASE", "RSS_FETCH_QUEUE");
		return importOpmlFeeds(env, xml, user);
	},
);
