export const prerender = false;

import { authRoute, HttpError, readJson } from "@/lib/api/http";
import { revokeApiToken, tokenWriteSchema, updateApiToken } from "@/lib/api/tokens/storage";

export const PATCH = authRoute(
	"tokens.update",
	"Failed to update token",
	async ({ request, params }, user) => {
		const tokenId = params.id?.trim();
		if (!tokenId) throw new HttpError(400, "Token id is required");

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
	async ({ params }, user) => {
		const tokenId = params.id?.trim();
		if (!tokenId) throw new HttpError(400, "Token id is required");

		if (!(await revokeApiToken(user, tokenId))) throw new HttpError(404, "Token not found");
		return { ok: true };
	},
);
