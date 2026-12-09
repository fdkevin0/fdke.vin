export const prerender = false;

import { env } from "cloudflare:workers";
import { applyChannelUpdate, parseChannelUpdate, telegramUpdateSchema } from "@/lib/ap/telegram";
import { apiRoute, HttpError, readJson } from "@/lib/api/http";
import { timingSafeEqual } from "@/lib/crypto";

export const POST = apiRoute(
	"telegram.webhook",
	"Failed to process update",
	async ({ request }) => {
		const provided = request.headers.get("x-telegram-bot-api-secret-token");
		if (
			!env.TELEGRAM_WEBHOOK_SECRET ||
			!provided ||
			!timingSafeEqual(provided, env.TELEGRAM_WEBHOOK_SECRET)
		) {
			throw new HttpError(401, "Unauthorized");
		}

		const allowedChatId = Number.parseInt(env.TELEGRAM_ALLOWED_CHAT_ID ?? "", 10);
		if (!Number.isFinite(allowedChatId)) {
			throw new HttpError(500, "Telegram allowlist is not configured");
		}

		const update = await readJson(request, telegramUpdateSchema);
		if (update instanceof Response) return update;
		// Any thrown error returns 500 so Telegram retries transient R2/D1 failures.
		return applyChannelUpdate(env, parseChannelUpdate(update, { allowedChatId }));
	},
);
