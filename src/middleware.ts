import { CLOUDFLARE_POLICY_AUD, CLOUDFLARE_TEAM_DOMAIN } from "astro:env/server";
import { defineMiddleware, sequence } from "astro:middleware";
import { jsonError } from "@/lib/api/http";
import { verifyApiToken } from "@/lib/api/tokens/storage";
import {
	getLocalMockUser,
	parseAudienceList,
	verifyCloudflareAccessToken,
} from "@/lib/cloudflare-access";
import {
	DEFAULT_SITE_LANG,
	getAcceptLanguageSiteLang,
	getCountrySiteLang,
	normalizeSiteLang,
	SITE_LANG_COOKIE_KEY,
	SITE_LANG_QUERY_KEY,
} from "@/lib/i18n";
import { matchProtectedRoute } from "@/lib/protected-routes";

/** Resolves the reader's language before anything else needs it. */
const localeMiddleware = defineMiddleware(async (context, next) => {
	if (context.isPrerendered) {
		context.locals.siteCountry = null;
		context.locals.siteDefaultLang = DEFAULT_SITE_LANG;
		return next();
	}

	const headers = context.request.headers;
	const country = headers.get("cf-ipcountry");
	context.locals.siteCountry = country;

	const rawCookie = context.cookies.get(SITE_LANG_COOKIE_KEY)?.value;
	const chosenLang =
		normalizeSiteLang(context.url.searchParams.get(SITE_LANG_QUERY_KEY) ?? undefined) ??
		normalizeSiteLang(rawCookie);

	if (chosenLang) {
		context.locals.siteDefaultLang = chosenLang;
		if (rawCookie !== chosenLang) {
			context.cookies.set(SITE_LANG_COOKIE_KEY, chosenLang, {
				path: "/",
				maxAge: 31_536_000,
				sameSite: "lax",
				secure: context.url.protocol === "https:",
			});
		}
		return next();
	}

	context.locals.siteDefaultLang =
		getAcceptLanguageSiteLang(headers.get("accept-language")) ??
		getCountrySiteLang(country ?? undefined);
	return next();
});

/** Gates protected routes on an Access session or a scoped API token. */
const authMiddleware = defineMiddleware(async (context, next) => {
	const { url } = context;
	context.locals.apiToken = null;
	context.locals.accessClaims = null;

	const route = matchProtectedRoute(url.pathname);
	if (!route.protected) {
		context.locals.user = null;
		return next();
	}

	const headers = context.isPrerendered ? null : context.request.headers;
	const unauth = () => {
		if (url.pathname.startsWith("/api/")) return jsonError(401, "Unauthorized");
		const authUrl = new URL("/auth", url);
		authUrl.searchParams.set("redirect", `${url.pathname}${url.search}`);
		return Response.redirect(authUrl);
	};

	const authorization = headers?.get("authorization");
	const bearerToken = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
	if (route.scope && bearerToken) {
		try {
			const verified = await verifyApiToken(bearerToken, route.scope);
			if (verified) {
				const { id, scopes, ownerEmail } = verified.token;
				context.locals.user = verified.owner;
				context.locals.apiToken = { id, scopes, ownerEmail };
				return next();
			}
		} catch (error) {
			console.error("API token verification failed:", error);
		}
		return jsonError(401, "Unauthorized");
	}

	if (import.meta.env.DEV) {
		const mockUser = getLocalMockUser();
		context.locals.user = mockUser;
		console.log("[auth:access] Bypassed for local dev - using mock user:", mockUser.email);
		return next();
	}

	const policyAud = CLOUDFLARE_POLICY_AUD ? parseAudienceList(CLOUDFLARE_POLICY_AUD) : [];
	if (!CLOUDFLARE_TEAM_DOMAIN || policyAud.length === 0) {
		console.error("Missing Cloudflare Access configuration");
		return new Response("Server configuration error", { status: 500 });
	}

	const token =
		headers?.get("cf-access-jwt-assertion") || context.cookies.get("CF_Authorization")?.value;
	if (!token) return unauth();

	try {
		const verified = await verifyCloudflareAccessToken({
			token,
			teamDomain: CLOUDFLARE_TEAM_DOMAIN,
			policyAud,
		});
		context.locals.user = verified.user;
		// Cached on locals so session views do not trigger a second JWKS lookup.
		context.locals.accessClaims = verified.claims;
		return next();
	} catch (error) {
		console.error("Cloudflare Access JWT validation failed:", error);
		return unauth();
	}
});

export const onRequest = sequence(localeMiddleware, authMiddleware);
