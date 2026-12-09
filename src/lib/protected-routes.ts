import type { ApiScope } from "@/lib/api/tokens/scopes";

const PROTECTED_ROUTES = (
	[
		["/auth{/}?"],
		["/api/tokens{/*}?"],
		["/api/ping{/}?", "api.ping"],
		["/api/dlsite{/*}?", "api.dlsite.read"],
		["/api/exhentai{/*}?", "api.exhentai.read"],
		["/api/feed{/*}?"],
		["/dashboard{/*}?"],
		["/tools/access{/}?"],
		["/tools/mail{/*}?"],
	] as readonly [string, ApiScope?][]
).map(([pathname, scope]) => ({ pattern: new URLPattern({ pathname }), scope: scope ?? null }));

export function matchProtectedRoute(pathname: string): {
	protected: boolean;
	scope: ApiScope | null;
} {
	const match = PROTECTED_ROUTES.find((route) => route.pattern.test({ pathname }));
	return { protected: match !== undefined, scope: match?.scope ?? null };
}
