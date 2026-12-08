import type { SiteLang } from "@/lib/i18n";

export interface SiteConfig {
	author: string;
	date: { locale: string | string[] | undefined; options: Intl.DateTimeFormatOptions };
	description: string;
	lang: string;
	ogLocale: string;
	title: string;
	url: string;
}

export interface SiteMeta {
	alternates?: { href: string; hreflang: string }[] | undefined;
	articleDate?: string | undefined;
	blogLanguage?: SiteLang | undefined;
	description?: string | undefined;
	ogImage?: string | undefined;
	rssHref?: string | undefined;
	showLanguageSwitcher?: boolean | undefined;
	title: string;
}
