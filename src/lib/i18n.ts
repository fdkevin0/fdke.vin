import Negotiator from "negotiator";

export const SITE_LANG_QUERY_KEY = "lang";
export const SITE_LANG_COOKIE_KEY = "site-language";
export const SITE_LANGS = ["zh", "en", "ja"] as const;
export type SiteLang = (typeof SITE_LANGS)[number];
export const DEFAULT_SITE_LANG: SiteLang = "en";

export const SITE_LANG_META: Record<
	SiteLang,
	{ htmlLang: string; label: string; ogLocale: string }
> = {
	en: { htmlLang: "en-GB", label: "English", ogLocale: "en_GB" },
	ja: { htmlLang: "ja-JP", label: "日本語", ogLocale: "ja_JP" },
	zh: { htmlLang: "zh-CN", label: "中文", ogLocale: "zh_CN" },
};

const NEGOTIABLE_LANGS: readonly SiteLang[] = [
	DEFAULT_SITE_LANG,
	...SITE_LANGS.filter((lang) => lang !== DEFAULT_SITE_LANG),
];

export function normalizeSiteLang(value: string | undefined): SiteLang | undefined {
	const primary = value?.trim().toLowerCase().split(/[-_]/)[0];
	if (primary === "en") return "en";
	if (primary === "ja" || primary === "jp") return "ja";
	if (primary === "zh" || primary === "cn") return "zh";
	return undefined;
}

export function getAcceptLanguageSiteLang(header: string | null | undefined): SiteLang | undefined {
	if (!header) return undefined;
	return normalizeSiteLang(
		new Negotiator({ headers: { "accept-language": header } }).language(NEGOTIABLE_LANGS),
	);
}

export const getSiteLangMeta = (lang: SiteLang) => SITE_LANG_META[lang];

export function getCountrySiteLang(country: string | undefined): SiteLang {
	const code = country?.toUpperCase();
	return code === "CN" ? "zh" : code === "JP" ? "ja" : "en";
}

export const getRequestSiteLang = (url: URL, fallback: SiteLang): SiteLang =>
	normalizeSiteLang(url.searchParams.get(SITE_LANG_QUERY_KEY) ?? undefined) ?? fallback;

export const hasExplicitSiteLang = (url: URL) =>
	normalizeSiteLang(url.searchParams.get(SITE_LANG_QUERY_KEY) ?? undefined) !== undefined;

export function getSiteUrlWithLang(url: URL, lang: SiteLang, explicit = true) {
	const next = new URL(url);
	if (explicit) next.searchParams.set(SITE_LANG_QUERY_KEY, lang);
	else next.searchParams.delete(SITE_LANG_QUERY_KEY);
	return `${next.pathname}${next.search}`;
}

export const withSiteLangQuery = (path: string, lang: SiteLang, explicit = true) =>
	getSiteUrlWithLang(new URL(path, "https://fdke.vin"), lang, explicit);

export const getPostsPath = (lang: SiteLang, page = 1, explicit = false) =>
	withSiteLangQuery(page === 1 ? "/posts/" : `/posts/${page}/`, lang, explicit);

export const getTagPath = (tag: string, lang: SiteLang, page = 1, explicit = false) =>
	withSiteLangQuery(page === 1 ? `/tags/${tag}/` : `/tags/${tag}/${page}/`, lang, explicit);

export const getTagsIndexPath = (lang: SiteLang, explicit = false) =>
	withSiteLangQuery("/tags/", lang, explicit);

export const getBlogRssPath = (lang: SiteLang, explicit = false) =>
	withSiteLangQuery("/rss.xml", lang, explicit);
