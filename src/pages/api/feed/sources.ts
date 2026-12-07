export const prerender = false;

import type { APIRoute } from "astro";
import {
	errorResponse,
	getErrorMessage,
	HttpError,
	jsonError,
	jsonNoStore,
	logApiError,
	requireAccessUser,
} from "@/lib/api/http";
import { resolveFeedSourceMetadata } from "@/lib/feed/extractor";
import { readCreateFeedSourceInput } from "@/lib/feed/request";
import { getFeedEnv } from "@/lib/feed/runtime";
import { createFeedSource, listFeedSources } from "@/lib/feed/storage";

export const GET: APIRoute = async ({ locals }) => {
	const user = requireAccessUser(locals.user);
	if (user instanceof Response) {
		return user;
	}

	try {
		const env = await getFeedEnv();
		const feeds = await listFeedSources(env);
		return jsonNoStore({ feeds });
	} catch (error) {
		logApiError("feed.sources.list", error, { user: user.email });
		return jsonError(500, getErrorMessage(error, "Failed to list feed sources"));
	}
};

export const POST: APIRoute = async ({ request, locals }) => {
	const user = requireAccessUser(locals.user);
	if (user instanceof Response) {
		return user;
	}

	try {
		const input = await readCreateFeedSourceInput(request);
		if (input instanceof Response) {
			return input;
		}

		const metadata = await resolveFeedSourceMetadata(input.feedUrl);
		const env = await getFeedEnv();
		const feed = await createFeedSource(
			env,
			{
				title: metadata.title,
				feedUrl: input.feedUrl,
				siteUrl: metadata.siteUrl,
				isActive: input.isActive,
				aiTranslationEnabled: input.aiTranslationEnabled,
			},
			user,
		);
		if (feed.isActive) {
			await env.RSS_FETCH_QUEUE.send({
				feedId: feed.id,
				feedUrl: feed.feedUrl,
				aiTranslationEnabled: feed.aiTranslationEnabled,
			});
		}
		return jsonNoStore({ feed }, { status: 201 });
	} catch (error) {
		if (!(error instanceof HttpError) || error.status >= 500) {
			logApiError("feed.sources.create", error, { user: user.email });
		}
		return errorResponse(error, "Failed to create feed source");
	}
};
