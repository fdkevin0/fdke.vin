import { type Opml, parseOpml } from "feedsmith";
import { getErrorMessage, HttpError, logApiError, parseHttpUrl } from "@/lib/api/http";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";
import { getFeedCoordinator } from "@/lib/feed/coordinator";
import { extractFeedDocument, fetchFeedText, resolveHttpUrl } from "@/lib/feed/extractor";
import type { FeedSourceCreateInput } from "@/lib/feed/request";
import {
	createFeedSource,
	FEED_SOURCE_INSERT_COLUMNS,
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
	const doc = extractFeedDocument(await fetchFeedText(input.feedUrl), { baseUrl: input.feedUrl });
	const title = doc.title?.trim();
	if (!title) throw new HttpError(400, "Feed did not provide a title");

	const feed = await createFeedSource(
		env,
		{
			title,
			feedUrl: input.feedUrl,
			siteUrl: resolveHttpUrl(doc.link, input.feedUrl) ?? null,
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
		if (feed.entries.length === 0) throw new Error("Feed does not contain supported item nodes");

		const saved = await upsertFeedEntries(env, {
			feedId: message.feedId,
			aiTranslationEnabled: message.aiTranslationEnabled,
			entries: feed.entries.slice(0, MAX_ENTRIES_PER_FETCH),
		});
		await sendQueueBatches(
			env.RSS_AI_QUEUE,
			saved.filter((s) => s.shouldQueueAi).map(({ itemId }) => ({ itemId })),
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

interface OpmlCandidate {
	feedUrl: string;
	title: string;
	siteUrl: string | null;
}

function collectOpmlFeeds(
	outlines: readonly Opml.Outline<string>[] | undefined,
	seen: Map<string, OpmlCandidate>,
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
	if (!xml.trim()) throw new HttpError(400, "Missing OPML content");
	if (new TextEncoder().encode(xml).byteLength > MAX_OPML_BYTES) {
		throw new HttpError(413, "OPML file exceeded maximum size limit");
	}

	let document: Opml.Document<string>;
	try {
		document = parseOpml(xml);
	} catch {
		throw new HttpError(400, "Invalid OPML file");
	}

	const candidates = new Map<string, OpmlCandidate>();
	collectOpmlFeeds(document.body?.outlines, candidates);
	if (candidates.size === 0) throw new HttpError(400, "No valid feed URLs found in OPML");

	const now = new Date().toISOString();
	const items = [...candidates.values()];
	const queuedMessages: FeedFetchMessage[] = [];
	let imported = 0;
	let skipped = 0;
	let failed = 0;

	try {
		const sql = `INSERT OR IGNORE INTO rss_feeds (${FEED_SOURCE_INSERT_COLUMNS})
			VALUES (?, ?, ?, ?, 1, 1, NULL, NULL, ?, ?, ?, ?)
			RETURNING id, feed_url AS feedUrl`;
		const results = await env.DATABASE.batch<{ id: string; feedUrl: string }>(
			items.map((c) =>
				env.DATABASE.prepare(sql).bind(
					crypto.randomUUID(),
					c.title,
					c.feedUrl,
					c.siteUrl,
					now,
					now,
					user.email,
					user.email,
				),
			),
		);
		for (const res of results) {
			const row = res.results?.[0];
			if (row) {
				imported += 1;
				queuedMessages.push({
					feedId: row.id,
					feedUrl: row.feedUrl,
					aiTranslationEnabled: true,
				});
			} else {
				skipped += 1;
			}
		}
	} catch (error) {
		failed = items.length;
		logApiError("feed.import-opml.batch", error, { user: user.email, count: items.length });
	}

	await sendQueueBatches(env.RSS_FETCH_QUEUE, queuedMessages);
	return { imported, skipped, failed };
}
