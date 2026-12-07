import { describe, expect, it } from "vitest";
import { getAcceptLanguageSiteLang, normalizeSiteLang } from "@/lib/i18n";

describe("normalizeSiteLang", () => {
	it("normalizes exact codes, legacy aliases, and BCP-47 subtags", () => {
		expect(normalizeSiteLang("en")).toBe("en");
		expect(normalizeSiteLang("en-US")).toBe("en");
		expect(normalizeSiteLang("en_GB")).toBe("en");
		expect(normalizeSiteLang("zh")).toBe("zh");
		expect(normalizeSiteLang("zh-CN")).toBe("zh");
		expect(normalizeSiteLang("zh-TW")).toBe("zh");
		expect(normalizeSiteLang("zh-Hans-SG")).toBe("zh");
		expect(normalizeSiteLang("cn")).toBe("zh");
		expect(normalizeSiteLang("ja")).toBe("ja");
		expect(normalizeSiteLang("ja-JP")).toBe("ja");
		expect(normalizeSiteLang("jp")).toBe("ja");
	});

	it("returns undefined for empty or unsupported language tags", () => {
		expect(normalizeSiteLang(undefined)).toBeUndefined();
		expect(normalizeSiteLang("")).toBeUndefined();
		expect(normalizeSiteLang("fr-FR")).toBeUndefined();
		expect(normalizeSiteLang("ko")).toBeUndefined();
	});
});

describe("getAcceptLanguageSiteLang", () => {
	it("picks the highest-quality supported language", () => {
		expect(getAcceptLanguageSiteLang("fr-FR,fr;q=0.9,zh-TW;q=0.8,en-US;q=0.7")).toBe("zh");
		expect(getAcceptLanguageSiteLang("en-US;q=0.5,ja-JP;q=0.9")).toBe("ja");
		expect(getAcceptLanguageSiteLang("en-GB,zh-CN;q=0.8")).toBe("en");
		expect(getAcceptLanguageSiteLang("zh-Hans-SG;q=0.8,en-US;q=0.7")).toBe("zh");
	});

	it("ignores zero, negative, or invalid weights and returns undefined when none match", () => {
		expect(getAcceptLanguageSiteLang("zh-CN;q=0,ja-JP;q=0.5")).toBe("ja");
		expect(getAcceptLanguageSiteLang("en-US;q=-0.5,ja-JP;q=0.5")).toBe("ja");
		expect(getAcceptLanguageSiteLang("en-US;q=abc,zh-CN;q=0.5")).toBe("zh");
		expect(getAcceptLanguageSiteLang("en;q=0, *")).toBe("zh");
		expect(getAcceptLanguageSiteLang("*")).toBe("en");
		expect(getAcceptLanguageSiteLang("fr-FR,de;q=0.8")).toBeUndefined();
		expect(getAcceptLanguageSiteLang("")).toBeUndefined();
		expect(getAcceptLanguageSiteLang(null)).toBeUndefined();
	});
});
