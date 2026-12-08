export const prerender = false;

import type { APIRoute } from "astro";
import { applyChannelUpdate, parseChannelUpdate, telegramUpdateSchema } from "@/lib/ap/telegram";
import { getErrorMessage, jsonError, jsonNoStore, logApiError, readJson } from "@/lib/api/http";
import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";
import { timingSafeEqual } from "@/lib/crypto";

const SECRET_HEADER = "x-telegram-bot-api-secret-token";

export const POST: APIRoute = async ({ request }) => {
	let env: Env;
	try {
		env = await requireCloudflareEnv(
			"DATABASE",
			"AP_BUCKET",
			"TELEGRAM_BOT_TOKEN",
			"AP_DELIVERY_QUEUE",
		);
	} catch (error) {
		logApiError("telegram.webhook", error);
		return jsonError(500, getErrorMessage(error, "Telegram ingestion is not configured"));
	}

	const provided = request.headers.get(SECRET_HEADER);
	if (
		!env.TELEGRAM_WEBHOOK_SECRET ||
		!provided ||
		!(await timingSafeEqual(provided, env.TELEGRAM_WEBHOOK_SECRET))
	) {
		return jsonError(401, "Unauthorized");
	}

	const allowedChatId = Number.parseInt(env.TELEGRAM_ALLOWED_CHAT_ID ?? "", 10);
	if (!Number.isFinite(allowedChatId)) {
		logApiError("telegram.webhook", new Error("TELEGRAM_ALLOWED_CHAT_ID is not a valid id"));
		return jsonError(500, "Telegram allowlist is not configured");
	}

	const update = await readJson(request, telegramUpdateSchema);
	if (update instanceof Response) return update;

	try {
		const outcome = await applyChannelUpdate(env, parseChannelUpdate(update, { allowedChatId }));
		return jsonNoStore(outcome, { status: 200 });
	} catch (error) {
		logApiError("telegram.webhook", error, { update_id: update.update_id });
		// A 500 lets Telegram retry transient failures (e.g. R2/D1 blips).
		return jsonError(500, getErrorMessage(error, "Failed to process update"));
	}
};
