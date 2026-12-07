declare module "@pagefind/default-ui" {
	class PagefindUI {
		constructor(arg: unknown);
	}
}

declare module "*.wasm" {
	const wasmModule: WebAssembly.Module;
	export default wasmModule;
}

// Optional runtime secrets not declared in `wrangler.jsonc` `secrets.required`.
// Required secrets are generated into `worker-configuration.d.ts` by `wrangler types`.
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
		apiToken: {
			id: string;
			scopes: string[];
			ownerEmail: string;
		} | null;
		siteCountry: string | null;
		siteDefaultLang: "zh" | "en" | "ja";
		/**
		 * The verified Access claims behind `user`, kept so a page can show the
		 * session without verifying the token a second time. Null when the caller
		 * authenticated with an API token or the local dev bypass.
		 */
		accessClaims: import("./lib/cloudflare-access").CloudflareAccessClaims | null;
	}
}
