export const prerender = false;

import { authRoute, HttpError } from "@/lib/api/http";
import { rotateApiToken } from "@/lib/api/tokens/storage";

export const POST = authRoute(
	"tokens.rotate",
	"Failed to rotate token",
	async ({ params }, user) => {
		const tokenId = params.id?.trim();
		if (!tokenId) throw new HttpError(400, "Token id is required");

		const rotated = await rotateApiToken({ user, tokenId });
		if (!rotated) throw new HttpError(404, "Token not found");
		return rotated;
	},
);
