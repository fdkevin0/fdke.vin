import { describe, expect, it } from "vitest";
import { parseAiTranslationResponse } from "@/lib/feed/ai";

describe("parseAiTranslationResponse", () => {
	it("parses a JSON string payload", () => {
		const raw = JSON.stringify({
			language: "ja",
			title_en: "Translated title",
			summary_en: "Translated summary",
		});

		expect(parseAiTranslationResponse(raw)).toEqual({
			language: "ja",
			title_en: "Translated title",
			summary_en: "Translated summary",
		});
	});

	it("accepts an already-parsed object payload from Workers AI json_schema mode", () => {
		const payload = {
			language: "zh",
			title_en: "English title",
			summary_en: "English summary",
		};

		expect(parseAiTranslationResponse(payload)).toEqual(payload);
	});

	it("rejects malformed JSON strings and incomplete objects", () => {
		expect(() => parseAiTranslationResponse("{invalid")).toThrow("AI response was not valid JSON");
		expect(() => parseAiTranslationResponse({ language: "en" })).toThrow(
			"AI response did not match the expected translation shape",
		);
	});
});
