const FALLBACK_PATH = "/dashboard/";

/** Resolves a post-login target against this origin (URL parsing closes `//` and `/\` bypasses). */
export function getSafeRedirectTarget(value: string | null, base: URL): string {
	if (!value) return FALLBACK_PATH;
	try {
		const target = new URL(value, base);
		if (target.origin !== base.origin || target.pathname.replace(/\/+$/, "") === "/auth") {
			return FALLBACK_PATH;
		}
		return `${target.pathname}${target.search}`;
	} catch {
		return FALLBACK_PATH;
	}
}
