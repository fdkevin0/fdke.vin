import { describe, expect, it } from "vitest";
import type { SiteLang } from "@/lib/i18n";
import {
	getPostPath,
	parsePostId,
	resolvePostBySlug,
	resolvePostsByLang,
	resolveTranslationsByLang,
	validatePosts,
} from "@/lib/post";

const post = (id: string) => ({ data: { lang: parsePostId(id).lang as SiteLang }, id });

describe("parsePostId", () => {
	it("parses date, hyphenated slug, and lang, and rejects malformed ids", () => {
		expect(parsePostId("2026-03-27-terminal-en")).toEqual({
			date: "2026-03-27",
			lang: "en",
			slug: "terminal",
		});
		expect(parsePostId("2018-05-17-how-to-ruin-your-exs-wedding-zh").slug).toBe(
			"how-to-ruin-your-exs-wedding",
		);
		expect(() => parsePostId("terminal-en")).toThrow(/naming convention/);
		expect(() => parsePostId("2026-03-27-terminal")).toThrow(/naming convention/);
	});
});

describe("validatePosts", () => {
	it("accepts valid posts and rejects lang mismatches or duplicate slug+lang pairs", () => {
		const posts = [post("2026-01-01-a-en"), post("2026-01-01-a-zh")];
		expect(validatePosts(posts)).toBe(posts);
		expect(() =>
			validatePosts([{ data: { lang: "ja" as SiteLang }, id: "2026-01-01-a-en" }]),
		).toThrow(/filename lang/);
		expect(() =>
			validatePosts([
				{ data: { lang: "en" as SiteLang }, id: "2026-01-01-a-en" },
				{ data: { lang: "en" as SiteLang }, id: "2026-01-02-a-en" },
			]),
		).toThrow(/Duplicate post locale entry "a:en"/);
	});
});

describe("post resolution", () => {
	const en = post("2026-01-01-alpha-en");
	const ja = post("2026-01-01-alpha-ja");
	const zh = post("2026-02-01-beta-zh");
	const all = [en, ja, zh];

	it("resolves one post per slug by requested lang and fallback priority", () => {
		expect(resolvePostsByLang(all, "ja").map((p) => p.id)).toEqual([ja.id, zh.id]);
		expect(resolvePostsByLang(all, "zh").map((p) => p.id)).toEqual([en.id, zh.id]);
	});

	it("resolves a single post by slug with fallback and returns undefined when missing", () => {
		expect(resolvePostBySlug(all, "ja", "alpha")?.id).toBe(ja.id);
		expect(resolvePostBySlug(all, "zh", "alpha")?.id).toBe(en.id);
		expect(resolvePostBySlug(all, "en", "missing")).toBeUndefined();
	});

	it("maps every site lang to its translation or undefined", () => {
		expect(resolveTranslationsByLang(all, en)).toEqual({ en, ja, zh: undefined });
	});

	it("builds post paths with lang query only when explicit", () => {
		expect(getPostPath(ja)).toBe("/posts/alpha/");
		expect(getPostPath(ja, true)).toBe("/posts/alpha/?lang=ja");
	});
});
