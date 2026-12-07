import { getErrorMessage } from "@/lib/api/http";
import { extractFeedDocument, fetchFeedText } from "@/lib/feed/extractor";
import type { FeedEnv } from "@/lib/feed/runtime";
import {
	queueAiMessages,
	recordFeedFetchFailure,
	recordFeedFetchSuccess,
	upsertFeedEntries,
} from "@/lib/feed/storage";
import { FEED_COORDINATOR_NAME, type FeedAiMessage, type FeedFetchMessage } from "@/lib/feed/types";

const MAX_ENTRIES_PER_FETCH = 30;

export async function processFeedFetchMessage(
	env: FeedEnv,
	message: FeedFetchMessage,
): Promise<void> {
	let ok = false;

	try {
		const { text } = await fetchFeedText(message.feedUrl);
		const feed = extractFeedDocument(text, { baseUrl: message.feedUrl });
		if (feed.entries.length === 0) {
			throw new Error("Feed does not contain supported item nodes");
		}

		const entries = feed.entries.slice(0, MAX_ENTRIES_PER_FETCH);
		const savedEntries = await upsertFeedEntries(env, {
			feedId: message.feedId,
			aiTranslationEnabled: message.aiTranslationEnabled,
			entries,
		});

		const aiMessages: FeedAiMessage[] = savedEntries
			.filter((saved) => saved.shouldQueueAi)
			.map((saved) => ({ itemId: saved.itemId }));

		await queueAiMessages(env, aiMessages);
		await recordFeedFetchSuccess(env, message.feedId);
		ok = true;
	} catch (error) {
		const errorMessage = getErrorMessage(error, "Feed fetch failed");
		await recordFeedFetchFailure(env, message.feedId, errorMessage);
		throw error;
	} finally {
		if (message.runId) {
			await notifyCoordinator(env, {
				runId: message.runId,
				ok,
			});
		}
	}
}

async function notifyCoordinator(
	env: FeedEnv,
	payload: { runId: string; ok: boolean },
): Promise<void> {
	const stub = env.FEED_COORDINATOR.get(env.FEED_COORDINATOR.idFromName(FEED_COORDINATOR_NAME));
	await stub.completeRunFeed(payload);
}
