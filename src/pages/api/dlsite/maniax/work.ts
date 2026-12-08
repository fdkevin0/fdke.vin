export const prerender = false;

import { getDlsiteWorkInfo, parseDlsiteLocale } from "@/lib/api/dlsite";
import { apiRoute, HttpError } from "@/lib/api/http";

export const GET = apiRoute("dlsite.maniax.work", "Failed to fetch DLsite work", ({ url }) => {
	const code = url.searchParams.get("code")?.trim();
	if (!code) throw new HttpError(400, "Please provide a code parameter");

	const localeParam = url.searchParams.get("locale");
	const locale = parseDlsiteLocale(localeParam);
	if (localeParam && !locale) throw new HttpError(400, "Invalid locale parameter");

	return getDlsiteWorkInfo(code, locale);
});
