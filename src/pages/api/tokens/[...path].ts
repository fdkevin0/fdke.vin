export const prerender = false;

import { authRoute, HttpError, jsonNoStore, readJson, routeSegments } from "@/lib/api/http";
import {
	createApiToken,
	listApiTokensForUser,
	revokeApiToken,
	rotateApiToken,
	tokenWriteSchema,
	updateApiToken,
} from "@/lib/api/tokens/storage";

const PREFIX = "/api/tokens";
const requireId = (pathname: string) => {
	const p = routeSegments(pathname, PREFIX);
	if (p?.length !== 1 || !p[0]?.trim()) throw new HttpError(404, "Not found");
	return p[0].trim();
};

export const GET = authRoute("tokens.list", "Failed to list tokens", async ({ url }, user) => {
	if (routeSegments(url.pathname, PREFIX)?.length !== 0) throw new HttpError(404, "Not found");
	return { tokens: await listApiTokensForUser(user) };
});

export const POST = authRoute(
	"tokens.post",
	"Failed to process token",
	async ({ request, url }, user) => {
		const p = routeSegments(url.pathname, PREFIX);
		if (!p) throw new HttpError(404, "Not found");
		if (p.length === 0) {
			const input = await readJson(request, tokenWriteSchema);
			return input instanceof Response
				? input
				: jsonNoStore(await createApiToken({ user, ...input }), { status: 201 });
		}
		if (p.length === 2 && p[1] === "rotate" && p[0]?.trim()) {
			const rotated = await rotateApiToken({ user, tokenId: p[0].trim() });
			if (!rotated) throw new HttpError(404, "Token not found");
			return rotated;
		}
		throw new HttpError(404, "Not found");
	},
);

export const PATCH = authRoute(
	"tokens.update",
	"Failed to update token",
	async ({ request, url }, user) => {
		const tokenId = requireId(url.pathname);
		const input = await readJson(request, tokenWriteSchema);
		if (input instanceof Response) return input;
		const token = await updateApiToken({ user, tokenId, ...input });
		if (!token) throw new HttpError(404, "Token not found");
		return { token };
	},
);

export const DELETE = authRoute(
	"tokens.delete",
	"Failed to revoke token",
	async ({ url }, user) => {
		if (!(await revokeApiToken(user, requireId(url.pathname)))) {
			throw new HttpError(404, "Token not found");
		}
		return { ok: true };
	},
);
