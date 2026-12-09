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

const LANG_ALIASES = new Map<string, SiteLang>([
	["en", "en"],
	["ja", "ja"],
	["jp", "ja"],
	["zh", "zh"],
	["cn", "zh"],
]);
const COUNTRY_LANGS = new Map<string, SiteLang>([
	["CN", "zh"],
	["JP", "ja"],
]);
const NEGOTIABLE_LANGS: readonly SiteLang[] = [
	DEFAULT_SITE_LANG,
	...SITE_LANGS.filter((lang) => lang !== DEFAULT_SITE_LANG),
];

export const normalizeSiteLang = (value: string | undefined): SiteLang | undefined =>
	LANG_ALIASES.get(value?.trim().toLowerCase().split(/[-_]/)[0] ?? "");

export const getAcceptLanguageSiteLang = (
	header: string | null | undefined,
): SiteLang | undefined =>
	header
		? normalizeSiteLang(
				new Negotiator({ headers: { "accept-language": header } }).language(NEGOTIABLE_LANGS),
			)
		: undefined;

export const getCountrySiteLang = (country: string | undefined): SiteLang =>
	COUNTRY_LANGS.get(country?.toUpperCase() ?? "") ?? DEFAULT_SITE_LANG;

export const hasExplicitSiteLang = (url: URL) =>
	normalizeSiteLang(url.searchParams.get(SITE_LANG_QUERY_KEY) ?? undefined) !== undefined;

export function getSiteUrlWithLang(url: URL, lang: SiteLang, explicit = true) {
	const next = new URL(url);
	if (explicit) next.searchParams.set(SITE_LANG_QUERY_KEY, lang);
	else next.searchParams.delete(SITE_LANG_QUERY_KEY);
	return `${next.pathname}${next.search}${next.hash}`;
}

export const withSiteLangQuery = (path: string, lang: SiteLang, explicit = true) =>
	getSiteUrlWithLang(new URL(path, "https://fdke.vin"), lang, explicit);
