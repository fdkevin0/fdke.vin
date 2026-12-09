import { describe, expect, it } from "vitest";
import { getSafeRedirectTarget } from "@/lib/auth-redirect";

const base = new URL("https://fdke.vin/auth?redirect=/dashboard");

describe("getSafeRedirectTarget", () => {
	it("keeps same-origin paths with query and strips fragments", () => {
		expect(getSafeRedirectTarget("/dashboard/feed", base)).toBe("/dashboard/feed");
		expect(getSafeRedirectTarget("/tools/mail?box=inbox", base)).toBe("/tools/mail?box=inbox");
		expect(getSafeRedirectTarget("/dashboard#frag", base)).toBe("/dashboard");
	});

	it("refuses cross-origin targets, backslash bypasses, /auth loops, and blanks", () => {
		expect(getSafeRedirectTarget("//evil.com", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("https://evil.com/", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("/\\evil.com", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("/\\/evil.com", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("\\\\evil.com", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("javascript:alert(1)", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("/auth", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("/auth/", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("/auth?redirect=/dashboard", base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget(null, base)).toBe("/dashboard/");
		expect(getSafeRedirectTarget("", base)).toBe("/dashboard/");
	});
});
