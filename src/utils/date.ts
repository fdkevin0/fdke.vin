import { siteConfig } from "@/site.config";

export const getFormattedDate = (date: Date, options?: Intl.DateTimeFormatOptions): string =>
	new Intl.DateTimeFormat(siteConfig.date.locale, {
		...siteConfig.date.options,
		...options,
	}).format(date);
