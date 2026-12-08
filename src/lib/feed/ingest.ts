import { type Opml, parseOpml } from "feedsmith";
import { getErrorMessage, HttpError, logApiError, parseHttpUrl } from "@/lib/api/http";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";
import { getFeedCoordinator } from "@/lib/feed/coordinator";
import {
	extractFeedDocument,
	fetchFeedText,
	resolveFeedSourceMetadata,
} from "@/lib/feed/extractor";
import type { FeedSourceCreateInput } from "@/lib/feed/request";
import {
	createFeedSource,
	listFeedSources,
	recordFeedFetchResult,
	sendQueueBatches,
	upsertFeedEntries,
} from "@/lib/feed/storage";
import type { FeedFetchMessage, FeedSource } from "@/lib/feed/types";

const MAX_ENTRIES_PER_FETCH = 30;
export const MAX_OPML_BYTES = 2 * 1024 * 1024;

export async function createAndEnqueueFeedSource(
	env: Pick<Env, "DATABASE" | "RSS_FETCH_QUEUE">,
	input: FeedSourceCreateInput,
	user: CloudflareAccessUser,
): Promise<FeedSource> {
	const metadata = await resolveFeedSourceMetadata(input.feedUrl);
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
	return feed;
}

export async function processFeedFetchMessage(env: Env, message: FeedFetchMessage): Promise<void> {
	let ok = false;

	try {
		const feed = extractFeedDocument(await fetchFeedText(message.feedUrl), {
			baseUrl: message.feedUrl,
		});
		if (feed.entries.length === 0) {
			throw new Error("Feed does not contain supported item nodes");
		}

		const savedEntries = await upsertFeedEntries(env, {
			feedId: message.feedId,
			aiTranslationEnabled: message.aiTranslationEnabled,
			entries: feed.entries.slice(0, MAX_ENTRIES_PER_FETCH),
		});

		await sendQueueBatches(
			env.RSS_AI_QUEUE,
			savedEntries
				.filter((saved) => saved.shouldQueueAi)
				.map((saved) => ({ itemId: saved.itemId })),
		);
		await recordFeedFetchResult(env, message.feedId);
		ok = true;
	} catch (error) {
		await recordFeedFetchResult(env, message.feedId, getErrorMessage(error, "Feed fetch failed"));
		throw error;
	} finally {
		if (message.runId) {
			await getFeedCoordinator(env).completeRunFeed({ runId: message.runId, ok });
		}
	}
}

interface OpmlFeedCandidate {
	feedUrl: string;
	title: string;
	siteUrl: string | null;
}

function collectOpmlFeeds(
	outlines: readonly Opml.Outline<string>[] | undefined,
	seen: Map<string, OpmlFeedCandidate>,
): void {
	if (!outlines) return;
	for (const outline of outlines) {
		const feedUrl = parseHttpUrl((outline.xmlUrl ?? outline.url)?.trim() ?? "");
		if (feedUrl && !seen.has(feedUrl)) {
			seen.set(feedUrl, {
				feedUrl,
				title: (outline.title || outline.text || "").trim() || new URL(feedUrl).hostname,
				siteUrl: parseHttpUrl(outline.htmlUrl?.trim() ?? ""),
			});
		}
		if (outline.outlines?.length) collectOpmlFeeds(outline.outlines, seen);
	}
}

export async function importOpmlFeeds(
	env: Pick<Env, "DATABASE" | "RSS_FETCH_QUEUE">,
	xml: string,
	user: CloudflareAccessUser,
): Promise<{ imported: number; skipped: number; failed: number }> {
	if (!xml.trim()) {
		throw new HttpError(400, "Missing OPML content");
	}
	if (new TextEncoder().encode(xml).byteLength > MAX_OPML_BYTES) {
		throw new HttpError(413, "OPML file exceeded maximum size limit");
	}

	let document: Opml.Document<string>;
	try {
		document = parseOpml(xml);
	} catch {
		throw new HttpError(400, "Invalid OPML file");
	}

	const candidates = new Map<string, OpmlFeedCandidate>();
	collectOpmlFeeds(document.body?.outlines, candidates);
	if (candidates.size === 0) {
		throw new HttpError(400, "No valid feed URLs found in OPML");
	}

	const existing = await listFeedSources(env);
	const knownUrls = new Set(
		existing.map((feed) => parseHttpUrl(feed.feedUrl.trim()) ?? feed.feedUrl).filter(Boolean),
	);

	let imported = 0;
	let skipped = 0;
	let failed = 0;
	const queuedMessages: FeedFetchMessage[] = [];

	for (const candidate of candidates.values()) {
		if (knownUrls.has(candidate.feedUrl)) {
			skipped += 1;
			continue;
		}
		try {
			const feed = await createFeedSource(
				env,
				{
					title: candidate.title,
					feedUrl: candidate.feedUrl,
					siteUrl: candidate.siteUrl,
					isActive: true,
					aiTranslationEnabled: true,
				},
				user,
			);
			imported += 1;
			knownUrls.add(candidate.feedUrl);
			queuedMessages.push({
				feedId: feed.id,
				feedUrl: feed.feedUrl,
				aiTranslationEnabled: feed.aiTranslationEnabled,
			});
		} catch (error) {
			if (error instanceof HttpError && error.status === 409) {
				skipped += 1;
				knownUrls.add(candidate.feedUrl);
			} else {
				failed += 1;
				logApiError("feed.import-opml.item", error, {
					user: user.email,
					feedUrl: candidate.feedUrl,
				});
			}
		}
	}

	await sendQueueBatches(env.RSS_FETCH_QUEUE, queuedMessages);
	return { imported, skipped, failed };
}
