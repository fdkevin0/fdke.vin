import { describe, expect, it } from "vitest";
import {
	getAcceptLanguageSiteLang,
	getCountrySiteLang,
	normalizeSiteLang,
	withSiteLangQuery,
} from "@/lib/i18n";

describe("normalizeSiteLang", () => {
	it("normalizes exact codes, legacy aliases, and BCP-47 subtags", () => {
		expect(normalizeSiteLang("en")).toBe("en");
		expect(normalizeSiteLang("en-US")).toBe("en");
		expect(normalizeSiteLang("en_GB")).toBe("en");
		expect(normalizeSiteLang("zh-CN")).toBe("zh");
		expect(normalizeSiteLang("zh-Hans-SG")).toBe("zh");
		expect(normalizeSiteLang("cn")).toBe("zh");
		expect(normalizeSiteLang("ja-JP")).toBe("ja");
		expect(normalizeSiteLang("jp")).toBe("ja");
	});

	it("returns undefined for empty, unsupported, or Object.prototype language tags", () => {
		expect(normalizeSiteLang(undefined)).toBeUndefined();
		expect(normalizeSiteLang("")).toBeUndefined();
		expect(normalizeSiteLang("fr-FR")).toBeUndefined();
		expect(normalizeSiteLang("ko")).toBeUndefined();
		expect(normalizeSiteLang("constructor")).toBeUndefined();
		expect(normalizeSiteLang("toString")).toBeUndefined();
		expect(normalizeSiteLang("__proto__")).toBeUndefined();
	});
});

describe("getCountrySiteLang", () => {
	it("maps CN/JP and falls back to en for unsupported or Object.prototype keys", () => {
		expect(getCountrySiteLang("CN")).toBe("zh");
		expect(getCountrySiteLang("jp")).toBe("ja");
		expect(getCountrySiteLang("US")).toBe("en");
		expect(getCountrySiteLang("constructor")).toBe("en");
		expect(getCountrySiteLang("toString")).toBe("en");
	});
});

describe("withSiteLangQuery", () => {
	it("preserves existing query params and hash, and strips lang when explicit is false", () => {
		expect(withSiteLangQuery("/posts/?foo=1#sec", "ja", true)).toBe("/posts/?foo=1&lang=ja#sec");
		expect(withSiteLangQuery("/posts/?foo=1&lang=ja#sec", "ja", false)).toBe("/posts/?foo=1#sec");
	});
});

describe("getAcceptLanguageSiteLang", () => {
	it("picks the highest-quality supported language and handles fallbacks", () => {
		expect(getAcceptLanguageSiteLang("fr-FR,fr;q=0.9,zh-TW;q=0.8,en-US;q=0.7")).toBe("zh");
		expect(getAcceptLanguageSiteLang("en-US;q=0.5,ja-JP;q=0.9")).toBe("ja");
		expect(getAcceptLanguageSiteLang("en-GB,zh-CN;q=0.8")).toBe("en");
		expect(getAcceptLanguageSiteLang("en;q=0, *")).toBe("zh");
		expect(getAcceptLanguageSiteLang("*")).toBe("en");
		expect(getAcceptLanguageSiteLang("fr-FR,de;q=0.8")).toBeUndefined();
		expect(getAcceptLanguageSiteLang(null)).toBeUndefined();
	});
});
