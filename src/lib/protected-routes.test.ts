import { describe, expect, it } from "vitest";
import { matchProtectedRoute } from "@/lib/protected-routes";

describe("matchProtectedRoute", () => {
	it("gates session-only protected routes with null scope", () => {
		expect(matchProtectedRoute("/auth")).toEqual({ protected: true, scope: null });
		expect(matchProtectedRoute("/api/tokens/abc")).toEqual({ protected: true, scope: null });
		expect(matchProtectedRoute("/api/feed/sources")).toEqual({ protected: true, scope: null });
		expect(matchProtectedRoute("/dashboard/notes")).toEqual({ protected: true, scope: null });
		expect(matchProtectedRoute("/dashboard/")).toEqual({ protected: true, scope: null });
		expect(matchProtectedRoute("/tools/access/")).toEqual({ protected: true, scope: null });
		expect(matchProtectedRoute("/tools/mail/inbox")).toEqual({ protected: true, scope: null });
	});

	it("maps token-capable API routes to their required scope", () => {
		expect(matchProtectedRoute("/api/ping")).toEqual({ protected: true, scope: "api.ping" });
		expect(matchProtectedRoute("/api/ping/")).toEqual({ protected: true, scope: "api.ping" });
		expect(matchProtectedRoute("/api/dlsite/works/1")).toEqual({
			protected: true,
			scope: "api.dlsite.read",
		});
		expect(matchProtectedRoute("/api/exhentai/gallery")).toEqual({
			protected: true,
			scope: "api.exhentai.read",
		});
	});

	it("leaves public routes and partial segment prefixes open", () => {
		expect(matchProtectedRoute("/")).toEqual({ protected: false, scope: null });
		expect(matchProtectedRoute("/posts/terminal/")).toEqual({ protected: false, scope: null });
		expect(matchProtectedRoute("/tools/camera")).toEqual({ protected: false, scope: null });
		expect(matchProtectedRoute("/api/ap/media/avatars/abc.jpg")).toEqual({
			protected: false,
			scope: null,
		});
		expect(matchProtectedRoute("/dashboards")).toEqual({ protected: false, scope: null });
		expect(matchProtectedRoute("/tools/mailbox")).toEqual({ protected: false, scope: null });
		expect(matchProtectedRoute("/api/tokensX")).toEqual({ protected: false, scope: null });
		expect(matchProtectedRoute("/authenticate")).toEqual({ protected: false, scope: null });
	});
});
