import { describe, expect, it } from "vitest";
import { jsonNoStore, routeSegments } from "@/lib/api/http";

describe("jsonNoStore", () => {
	it("preserves Headers instances and sets Cache-Control: no-store by default", async () => {
		const res = jsonNoStore({ ok: true }, { headers: new Headers({ "X-Custom": "1" }) });
		expect(res.headers.get("X-Custom")).toBe("1");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(res.headers.get("Content-Type")).toContain("application/json");
		expect(await res.json()).toEqual({ ok: true });

		const customCc = jsonNoStore(
			{ ok: true },
			{ headers: new Headers({ "Cache-Control": "private, max-age=60" }) },
		);
		expect(customCc.headers.get("Cache-Control")).toBe("private, max-age=60");
	});
});

describe("routeSegments", () => {
	it("splits exact single-slash segments with at most one trailing slash", () => {
		expect(routeSegments("/api/tokens", "/api/tokens")).toEqual([]);
		expect(routeSegments("/api/tokens/", "/api/tokens")).toEqual([]);
		expect(routeSegments("/api/tokens/abc/rotate/", "/api/tokens")).toEqual(["abc", "rotate"]);
		expect(routeSegments("/api/feed/sources/", "/api/feed")).toEqual(["sources"]);
		expect(routeSegments("/")).toEqual([]);
		expect(routeSegments("/robots.txt")).toEqual(["robots.txt"]);
		expect(routeSegments("/robots.txt/extra")).toEqual(["robots.txt", "extra"]);
	});

	it("rejects empty segments, slash runs, and prefix mismatches", () => {
		expect(routeSegments("/api/tokens//", "/api/tokens")).toBeNull();
		expect(routeSegments("/api/tokens///", "/api/tokens")).toBeNull();
		expect(routeSegments("/api/tokens/abc//rotate", "/api/tokens")).toBeNull();
		expect(routeSegments("/api/feed///sources///", "/api/feed")).toBeNull();
		expect(routeSegments("/api/feed/sources//123", "/api/feed")).toBeNull();
		expect(routeSegments("/api/tokensX", "/api/tokens")).toBeNull();
		expect(routeSegments("//")).toBeNull();
		expect(routeSegments("//1.1.1.1//")).toBeNull();
		expect(routeSegments("")).toEqual([]);
	});
});
