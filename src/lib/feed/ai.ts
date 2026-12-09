import { z } from "zod";
import { getErrorMessage } from "@/lib/api/http";
import { dbFirst, dbRun } from "@/lib/db";

const FEED_TRANSLATION_MODEL = "@cf/google/gemma-3-12b-it";

const aiTranslationResponseSchema = z.object({
	language: z
		.string()
		.describe("Source language as a lowercase ISO-639-1 code. Return an empty string if unknown."),
	title_en: z.string().describe("English translation of the RSS item title."),
	summary_en: z.string().describe("English translation of the RSS item summary."),
});

const { $schema: _, ...FEED_TRANSLATION_RESPONSE_SCHEMA } = z.toJSONSchema(
	aiTranslationResponseSchema,
);

const setAiStatus = (env: Env, itemId: string, status: "processing" | "failed") =>
	dbRun(
		env.DATABASE,
		"UPDATE rss_feed_items SET ai_status = ?, updated_at = ? WHERE id = ?",
		status,
		new Date().toISOString(),
		itemId,
	);

export async function processAiMessage(env: Env, itemId: string): Promise<void> {
	if (!env.AI) {
		console.error("[feed:ai] AI binding is not configured", { itemId });
		await setAiStatus(env, itemId, "failed");
		return;
	}

	const item = await dbFirst<{ title: string; url: string; summary: string | null }>(
		env.DATABASE,
		"SELECT title, url, summary FROM rss_feed_items WHERE id = ?",
		itemId,
	);
	if (!item) {
		console.error("[feed:ai] feed item not found for AI processing", { itemId });
		return;
	}
	if (!item.summary) {
		console.error("[feed:ai] feed item summary is missing", {
			itemId,
			title: item.title,
			url: item.url,
		});
		await setAiStatus(env, itemId, "failed");
		return;
	}

	await setAiStatus(env, itemId, "processing");

	try {
		const content = item.summary.slice(0, 4000);
		const response = (await env.AI.run(FEED_TRANSLATION_MODEL as keyof AiModels, {
			messages: [
				{
					role: "system",
					content:
						"You translate RSS item titles and summaries for a bilingual RSS dashboard. Detect the original language, translate into concise natural English, and preserve meaning. If the source language is English, keep the original title and summary. Return only fields that satisfy the provided JSON schema. For language, return a lowercase ISO-639-1 code, or an empty string if unknown.",
				},
				{
					role: "user",
					content: [`Title: ${item.title}`, `URL: ${item.url}`, "RSS summary:", content].join(
						"\n\n",
					),
				},
			],
			response_format: { type: "json_schema", json_schema: FEED_TRANSLATION_RESPONSE_SCHEMA },
		})) as { response?: unknown; result?: { response?: unknown } };

		const parsed = parseAiTranslationResponse(
			response?.response ?? response?.result?.response ?? response,
		);
		await dbRun(
			env.DATABASE,
			`UPDATE rss_feed_items
			 SET source_language = ?, title_en = ?, summary_en = ?, ai_status = 'complete', updated_at = ?
			 WHERE id = ?`,
			parsed.language.trim().toLowerCase() || null,
			parsed.title_en.trim() || item.title,
			parsed.summary_en.trim() || content,
			new Date().toISOString(),
			itemId,
		);
	} catch (error) {
		console.error("[feed:ai] AI processing failed", {
			itemId,
			title: item.title,
			url: item.url,
			error: getErrorMessage(error, "Unknown error"),
		});
		await setAiStatus(env, itemId, "failed");
	}
}

export function parseAiTranslationResponse(
	payload: unknown,
): z.output<typeof aiTranslationResponseSchema> {
	let json: unknown = payload;
	if (typeof payload === "string") {
		try {
			json = JSON.parse(payload.trim());
		} catch {
			throw new Error("AI response was not valid JSON");
		}
	}
	const result = aiTranslationResponseSchema.safeParse(json);
	if (!result.success) {
		throw new Error("AI response did not match the expected translation shape");
	}
	return result.data;
}
