import type { ApiScope } from "@/lib/api/tokens/scopes";

/** Single source of truth for auth-gated routes and optional scoped API token access. */
const PROTECTED_ROUTES: { pattern: URLPattern; scope?: ApiScope }[] = [
	{ pattern: new URLPattern({ pathname: "/auth{/}?" }) },
	{ pattern: new URLPattern({ pathname: "/api/tokens{/*}?" }) },
	{ pattern: new URLPattern({ pathname: "/api/ping{/}?" }), scope: "api.ping" },
	{ pattern: new URLPattern({ pathname: "/api/dlsite{/*}?" }), scope: "api.dlsite.read" },
	{ pattern: new URLPattern({ pathname: "/api/exhentai{/*}?" }), scope: "api.exhentai.read" },
	{ pattern: new URLPattern({ pathname: "/api/feed{/*}?" }) },
	{ pattern: new URLPattern({ pathname: "/dashboard{/*}?" }) },
	{ pattern: new URLPattern({ pathname: "/tools/access{/}?" }) },
	{ pattern: new URLPattern({ pathname: "/tools/mail{/*}?" }) },
];

export function matchProtectedRoute(pathname: string): {
	protected: boolean;
	scope: ApiScope | null;
} {
	const match = PROTECTED_ROUTES.find((route) => route.pattern.test({ pathname }));
	return { protected: match !== undefined, scope: match?.scope ?? null };
}
