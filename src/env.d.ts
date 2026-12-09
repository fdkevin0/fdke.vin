declare module "@pagefind/default-ui" {
	class PagefindUI {
		constructor(arg: unknown);
	}
}

// Optional runtime secrets not declared in `wrangler.jsonc` `secrets.required`.
interface OptionalWorkerSecrets {
	EXHENTAI_COOKIE?: string;
}

declare namespace Cloudflare {
	interface Env extends OptionalWorkerSecrets {}
}

interface Env extends OptionalWorkerSecrets {}

declare namespace App {
	interface Locals {
		user: import("./lib/cloudflare-access").CloudflareAccessUser | null;
		apiToken: { id: string; scopes: string[]; ownerEmail: string } | null;
		siteCountry: string | null;
		siteDefaultLang: import("./lib/i18n").SiteLang;
		accessClaims: import("./lib/cloudflare-access").CloudflareAccessClaims | null;
	}
}
