export const prerender = false;

import { env } from "cloudflare:workers";
import { z } from "zod";
import { apiRoute, HttpError, readJson } from "@/lib/api/http";
import { extendFeedItemVisibility, VISIBILITY_WINDOW_MS } from "@/lib/feed/storage";

const clickSchema = z.object({
	itemId: z.string("Missing itemId").trim().min(1, "Missing itemId"),
});

export const POST = apiRoute(
	"reading.click",
	"Failed to extend reading item visibility",
	async ({ request }) => {
		const body = await readJson(request, clickSchema);
		if (body instanceof Response) return body;

		const visibleUntil = new Date(Date.now() + VISIBILITY_WINDOW_MS).toISOString();
		const clickCount = await extendFeedItemVisibility(env, body.itemId, visibleUntil);
		if (clickCount === null) throw new HttpError(404, "Reading item not found");
		return { ok: true, itemId: body.itemId, visibleUntil, clickCount };
	},
);
