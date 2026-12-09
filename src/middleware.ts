import { CLOUDFLARE_POLICY_AUD, CLOUDFLARE_TEAM_DOMAIN } from "astro:env/server";
import { defineMiddleware } from "astro:middleware";
import { jsonError } from "@/lib/api/http";
import { parseAudienceList, verifyCloudflareAccessToken } from "@/lib/cloudflare-access";
import {
	DEFAULT_SITE_LANG,
	getAcceptLanguageSiteLang,
	getCountrySiteLang,
	normalizeSiteLang,
	SITE_LANG_COOKIE_KEY,
	SITE_LANG_QUERY_KEY,
} from "@/lib/i18n";
import { matchProtectedRoute } from "@/lib/protected-routes";

export const onRequest = defineMiddleware(async (context, next) => {
	const { url, locals, cookies, isPrerendered } = context;
	const headers = isPrerendered ? null : context.request.headers;

	if (!headers) {
		locals.siteCountry = null;
		locals.siteDefaultLang = DEFAULT_SITE_LANG;
	} else {
		const country = headers.get("cf-ipcountry");
		locals.siteCountry = country;
		const rawCookie = cookies.get(SITE_LANG_COOKIE_KEY)?.value;
		const chosen =
			normalizeSiteLang(url.searchParams.get(SITE_LANG_QUERY_KEY) ?? undefined) ??
			normalizeSiteLang(rawCookie);
		if (chosen) {
			locals.siteDefaultLang = chosen;
			if (rawCookie !== chosen) {
				cookies.set(SITE_LANG_COOKIE_KEY, chosen, {
					path: "/",
					maxAge: 31_536_000,
					sameSite: "lax",
					secure: url.protocol === "https:",
				});
			}
		} else {
			locals.siteDefaultLang =
				getAcceptLanguageSiteLang(headers.get("accept-language")) ??
				getCountrySiteLang(country ?? undefined);
		}
	}

	locals.user = null;
	locals.apiToken = null;
	locals.accessClaims = null;

	const route = matchProtectedRoute(url.pathname);
	if (!route.protected) return next();

	const unauth = () => {
		if (url.pathname.startsWith("/api/")) return jsonError(401, "Unauthorized");
		const authUrl = new URL("/auth", url);
		authUrl.searchParams.set("redirect", `${url.pathname}${url.search}`);
		return Response.redirect(authUrl);
	};

	const authHeader = headers?.get("authorization");
	const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
	if (route.scope && bearerToken) {
		try {
			// Dynamic import keeps `cloudflare:workers` out of Node prerendering during `astro build`.
			const { verifyApiToken } = await import("@/lib/api/tokens/storage");
			const verified = await verifyApiToken(bearerToken, route.scope);
			if (verified) {
				const { id, scopes, ownerEmail } = verified.token;
				locals.user = verified.owner;
				locals.apiToken = { id, scopes, ownerEmail };
				return next();
			}
		} catch (error) {
			console.error("API token verification failed:", error);
		}
		return jsonError(401, "Unauthorized");
	}

	if (import.meta.env.DEV) {
		locals.user = {
			email: "local-dev@example.com",
			name: "Local Developer",
			uid: "local-dev-uid",
			common_name: "local-dev",
		};
		return next();
	}

	const policyAud = CLOUDFLARE_POLICY_AUD ? parseAudienceList(CLOUDFLARE_POLICY_AUD) : [];
	if (!CLOUDFLARE_TEAM_DOMAIN || policyAud.length === 0) {
		console.error("Missing Cloudflare Access configuration");
		return new Response("Server configuration error", { status: 500 });
	}

	const token = headers?.get("cf-access-jwt-assertion") || cookies.get("CF_Authorization")?.value;
	if (!token) return unauth();

	try {
		const verified = await verifyCloudflareAccessToken({
			token,
			teamDomain: CLOUDFLARE_TEAM_DOMAIN,
			policyAud,
		});
		locals.user = verified.user;
		locals.accessClaims = verified.claims;
		return next();
	} catch (error) {
		console.error("Cloudflare Access JWT validation failed:", error);
		return unauth();
	}
});
