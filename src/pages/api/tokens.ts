export const prerender = false;

import { authRoute, readJson } from "@/lib/api/http";
import { createApiToken, listApiTokensForUser, tokenWriteSchema } from "@/lib/api/tokens/storage";

export const GET = authRoute("tokens.list", "Failed to list tokens", async (_ctx, user) => ({
	tokens: await listApiTokensForUser(user),
}));

export const POST = authRoute(
	"tokens.create",
	"Failed to create token",
	async ({ request }, user) => {
		const input = await readJson(request, tokenWriteSchema);
		if (input instanceof Response) return input;
		return createApiToken({ user, ...input });
	},
	{ status: 201 },
);
