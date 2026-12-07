import { getErrorMessage, HttpError } from "@/lib/api/http";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";
import { sha256Hex } from "@/lib/crypto";
import type { FeedEnv } from "@/lib/feed/runtime";
import type {
	FeedAiMessage,
	FeedReadingItem,
	FeedSource,
	FeedSourceInput,
	ParsedFeedEntry,
} from "@/lib/feed/types";

const FEED_SOURCE_COLUMNS =
	"id, title, feed_url, site_url, is_active, ai_translation_enabled, last_fetched_at, last_error, created_at, updated_at, created_by_email, updated_by_email";

const QUEUE_BATCH_SIZE = 100;
const VISIBILITY_WINDOW_MS = 24 * 60 * 60 * 1000;

interface FeedSourceRow {
	id: string;
	title: string;
	feed_url: string;
	site_url: string | null;
	is_active: number;
	ai_translation_enabled: number;
	last_fetched_at: string | null;
	last_error: string | null;
	created_at: string;
	updated_at: string;
	created_by_email: string;
	updated_by_email: string;
}

interface FeedReadingRow {
	item_id: string;
	feed_id: string;
	feed_title: string;
	title: string;
	title_en: string | null;
	url: string;
	published_at: string | null;
	visible_until: string | null;
	click_count: number;
	source_language: string | null;
	summary_en: string | null;
	summary: string | null;
}

export async function listFeedSources(env: Pick<FeedEnv, "DATABASE">): Promise<FeedSource[]> {
	const result = await env.DATABASE.prepare(
		`SELECT ${FEED_SOURCE_COLUMNS}
		 FROM rss_feeds
		 ORDER BY updated_at DESC`,
	).all<FeedSourceRow>();

	return (result.results ?? []).map(mapFeedSourceRow);
}

export async function listActiveFeedSources(env: Pick<FeedEnv, "DATABASE">): Promise<FeedSource[]> {
	const result = await env.DATABASE.prepare(
		`SELECT ${FEED_SOURCE_COLUMNS}
		 FROM rss_feeds
		 WHERE is_active = 1
		 ORDER BY updated_at DESC`,
	).all<FeedSourceRow>();

	return (result.results ?? []).map(mapFeedSourceRow);
}

export async function createFeedSource(
	env: Pick<FeedEnv, "DATABASE">,
	input: FeedSourceInput,
	user: CloudflareAccessUser,
): Promise<FeedSource> {
	const now = new Date().toISOString();
	const id = crypto.randomUUID();

	try {
		await env.DATABASE.prepare(
			`INSERT INTO rss_feeds (
			 ${FEED_SOURCE_COLUMNS}
			) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
		)
			.bind(
				id,
				input.title,
				input.feedUrl,
				input.siteUrl,
				input.isActive ? 1 : 0,
				input.aiTranslationEnabled ? 1 : 0,
				now,
				now,
				user.email,
				user.email,
			)
			.run();
	} catch (error) {
		const message = getErrorMessage(error, "");
		if (message.includes("UNIQUE constraint failed") || message.includes("rss_feeds.feed_url")) {
			throw new HttpError(409, "Feed source already exists");
		}
		throw error;
	}

	return {
		id,
		...input,
		lastFetchedAt: null,
		lastError: null,
		createdAt: now,
		updatedAt: now,
		createdByEmail: user.email,
		updatedByEmail: user.email,
	};
}

export async function updateFeedSource(
	env: Pick<FeedEnv, "DATABASE">,
	id: string,
	input: FeedSourceInput,
	user: CloudflareAccessUser,
): Promise<FeedSource | null> {
	const now = new Date().toISOString();
	const row = await env.DATABASE.prepare(
		`UPDATE rss_feeds
		 SET title = ?, feed_url = ?, site_url = ?, is_active = ?, ai_translation_enabled = ?, updated_at = ?, updated_by_email = ?
		 WHERE id = ?
		 RETURNING ${FEED_SOURCE_COLUMNS}`,
	)
		.bind(
			input.title,
			input.feedUrl,
			input.siteUrl,
			input.isActive ? 1 : 0,
			input.aiTranslationEnabled ? 1 : 0,
			now,
			user.email,
			id,
		)
		.first<FeedSourceRow>();

	return row ? mapFeedSourceRow(row) : null;
}

export async function deleteFeedSource(
	env: Pick<FeedEnv, "DATABASE">,
	id: string,
): Promise<boolean> {
	const result = await env.DATABASE.prepare("DELETE FROM rss_feeds WHERE id = ?").bind(id).run();
	return (result.meta.changes ?? 0) > 0;
}

export async function getFeedSourceById(
	env: Pick<FeedEnv, "DATABASE">,
	id: string,
): Promise<FeedSource | null> {
	const row = await env.DATABASE.prepare(
		`SELECT ${FEED_SOURCE_COLUMNS}
		 FROM rss_feeds WHERE id = ?`,
	)
		.bind(id)
		.first<FeedSourceRow>();

	return row ? mapFeedSourceRow(row) : null;
}

export async function countFailedFeedItemsForAiRetry(
	env: Pick<FeedEnv, "DATABASE">,
): Promise<number> {
	const row = await env.DATABASE.prepare(
		`SELECT COUNT(*) AS total
		 FROM rss_feed_items
		 WHERE ai_status = 'failed' AND summary IS NOT NULL AND TRIM(summary) != ''`,
	).first<{ total: number }>();

	return Number(row?.total ?? 0);
}

export async function retryFailedFeedItemsAi(
	env: Pick<FeedEnv, "DATABASE" | "RSS_AI_QUEUE">,
): Promise<number> {
	const now = new Date().toISOString();
	const result = await env.DATABASE.prepare(
		`UPDATE rss_feed_items
		 SET ai_status = 'pending', updated_at = ?
		 WHERE ai_status = 'failed' AND summary IS NOT NULL AND TRIM(summary) != ''
		 RETURNING id`,
	)
		.bind(now)
		.all<{ id: string }>();

	const items = result.results ?? [];
	if (items.length === 0) {
		return 0;
	}

	await queueAiMessages(
		env,
		items.map((item) => ({
			itemId: item.id,
		})),
	);

	return items.length;
}

export async function listVisibleFeedItems(
	env: Pick<FeedEnv, "DATABASE">,
): Promise<FeedReadingItem[]> {
	const nowMs = Date.now();
	const nowIso = new Date(nowMs).toISOString();
	const fallbackCutoffIso = new Date(nowMs - VISIBILITY_WINDOW_MS).toISOString();

	const result = await env.DATABASE.prepare(
		`SELECT items.id AS item_id, items.feed_id, feeds.title AS feed_title, items.title, items.title_en, items.url, items.published_at,
		 items.visible_until, items.click_count, items.source_language, items.summary_en, items.summary
		 FROM rss_feed_items AS items
		 JOIN rss_feeds AS feeds ON feeds.id = items.feed_id
		 WHERE items.visible_until > ?1
		    OR (items.visible_until IS NULL AND items.created_at > ?2)
		 ORDER BY COALESCE(items.published_at, items.created_at) DESC`,
	)
		.bind(nowIso, fallbackCutoffIso)
		.all<FeedReadingRow>();

	return (result.results ?? []).map((row) => ({
		itemId: row.item_id,
		feedId: row.feed_id,
		feedTitle: row.feed_title,
		title: row.title,
		titleEn: row.title_en,
		url: row.url,
		publishedAt: row.published_at,
		visibleUntil: row.visible_until,
		clickCount: Number(row.click_count ?? 0),
		sourceLanguage: row.source_language,
		summaryEn: row.summary_en,
		summary: row.summary,
	}));
}

export async function extendFeedItemVisibility(
	env: Pick<FeedEnv, "DATABASE">,
	itemId: string,
	visibleUntil: string,
): Promise<number | null> {
	const row = await env.DATABASE.prepare(
		`UPDATE rss_feed_items
		 SET visible_until = ?, click_count = COALESCE(click_count, 0) + 1, updated_at = ?
		 WHERE id = ?
		 RETURNING click_count`,
	)
		.bind(visibleUntil, new Date().toISOString(), itemId)
		.first<{ click_count: number }>();

	return row ? Number(row.click_count ?? 0) : null;
}

export async function recordFeedFetchSuccess(
	env: Pick<FeedEnv, "DATABASE">,
	feedId: string,
): Promise<void> {
	const now = new Date().toISOString();
	await env.DATABASE.prepare(
		"UPDATE rss_feeds SET last_fetched_at = ?, last_error = NULL, updated_at = ? WHERE id = ?",
	)
		.bind(now, now, feedId)
		.run();
}

export async function recordFeedFetchFailure(
	env: Pick<FeedEnv, "DATABASE">,
	feedId: string,
	error: string,
): Promise<void> {
	const now = new Date().toISOString();
	await env.DATABASE.prepare("UPDATE rss_feeds SET last_error = ?, updated_at = ? WHERE id = ?")
		.bind(error.slice(0, 500), now, feedId)
		.run();
}

const UPSERT_FEED_ENTRY_SQL = `INSERT INTO rss_feed_items (
	 id, feed_id, guid_hash, title, title_en, url, author, published_at,
	 source_language, summary, summary_en, ai_status, visible_until, click_count,
	 created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	 ON CONFLICT(id) DO UPDATE SET
	 title = excluded.title,
	 url = excluded.url,
	 author = excluded.author,
	 published_at = excluded.published_at,
	 source_language = CASE
		WHEN excluded.ai_status = 'skipped' THEN excluded.source_language
		WHEN rss_feed_items.title != excluded.title
			OR COALESCE(rss_feed_items.summary, '') != COALESCE(excluded.summary, '')
		THEN NULL
		ELSE rss_feed_items.source_language
	 END,
	 summary = excluded.summary,
	 title_en = CASE
		WHEN excluded.ai_status = 'skipped' THEN excluded.title_en
		WHEN rss_feed_items.title != excluded.title
			OR COALESCE(rss_feed_items.summary, '') != COALESCE(excluded.summary, '')
		THEN NULL
		ELSE rss_feed_items.title_en
	 END,
	 summary_en = CASE
		WHEN excluded.ai_status = 'skipped' THEN excluded.summary_en
		WHEN rss_feed_items.title != excluded.title
			OR COALESCE(rss_feed_items.summary, '') != COALESCE(excluded.summary, '')
		THEN NULL
		ELSE rss_feed_items.summary_en
	 END,
	 visible_until = COALESCE(rss_feed_items.visible_until, excluded.visible_until),
	 updated_at = excluded.updated_at,
	 ai_status = CASE
		WHEN excluded.ai_status = 'skipped' THEN 'skipped'
		WHEN rss_feed_items.title != excluded.title
			OR COALESCE(rss_feed_items.summary, '') != COALESCE(excluded.summary, '')
		THEN 'pending'
		WHEN rss_feed_items.summary_en IS NOT NULL THEN rss_feed_items.ai_status
		ELSE 'pending'
	 END
	 RETURNING id, ai_status`;

export async function upsertFeedEntries(
	env: Pick<FeedEnv, "DATABASE">,
	options: {
		feedId: string;
		aiTranslationEnabled: boolean;
		entries: ParsedFeedEntry[];
	},
): Promise<{ itemId: string; shouldQueueAi: boolean }[]> {
	if (options.entries.length === 0) {
		return [];
	}

	const nowMs = Date.now();
	const now = new Date(nowMs).toISOString();
	const visibleUntil = new Date(nowMs + VISIBILITY_WINDOW_MS).toISOString();

	const hashes = await Promise.all(
		options.entries.map((entry) => sha256Hex(`${options.feedId}:${entry.id}`)),
	);

	const statements = options.entries.map((entry, index) => {
		const guidHash = hashes[index] as string;
		const summary = entry.summary?.trim() || null;
		const hasSummary = Boolean(summary);
		const titleEn = options.aiTranslationEnabled ? null : entry.title;
		const sourceLanguage = options.aiTranslationEnabled ? null : "en";
		const summaryEn = options.aiTranslationEnabled ? null : summary;
		const aiStatus = hasSummary && options.aiTranslationEnabled ? "pending" : "skipped";

		return env.DATABASE.prepare(UPSERT_FEED_ENTRY_SQL).bind(
			guidHash,
			options.feedId,
			guidHash,
			entry.title,
			titleEn,
			entry.url,
			entry.author,
			entry.publishedAt,
			sourceLanguage,
			summary,
			summaryEn,
			aiStatus,
			visibleUntil,
			0,
			now,
			now,
		);
	});

	const results = await env.DATABASE.batch<{ id: string; ai_status: string }>(statements);
	return results.map((result, index) => {
		const row = result.results?.[0];
		return {
			itemId: row?.id ?? (hashes[index] as string),
			shouldQueueAi: row?.ai_status === "pending",
		};
	});
}

export async function getFeedItemForAi(
	env: Pick<FeedEnv, "DATABASE">,
	itemId: string,
): Promise<{ itemId: string; title: string; url: string; summary: string | null } | null> {
	const row = await env.DATABASE.prepare(
		`SELECT id, title, url, summary
		 FROM rss_feed_items
		 WHERE id = ?`,
	)
		.bind(itemId)
		.first<{ id: string; title: string; url: string; summary: string | null }>();

	return row
		? {
				itemId: row.id,
				title: row.title,
				url: row.url,
				summary: row.summary,
			}
		: null;
}

export async function markFeedItemAiProcessing(
	env: Pick<FeedEnv, "DATABASE">,
	itemId: string,
): Promise<void> {
	await env.DATABASE.prepare(
		"UPDATE rss_feed_items SET ai_status = 'processing', updated_at = ? WHERE id = ?",
	)
		.bind(new Date().toISOString(), itemId)
		.run();
}

export async function markFeedItemAiFailed(
	env: Pick<FeedEnv, "DATABASE">,
	itemId: string,
): Promise<void> {
	await env.DATABASE.prepare(
		"UPDATE rss_feed_items SET ai_status = 'failed', updated_at = ? WHERE id = ?",
	)
		.bind(new Date().toISOString(), itemId)
		.run();
}

export async function recordFeedItemAiResult(
	env: Pick<FeedEnv, "DATABASE">,
	options: {
		itemId: string;
		sourceLanguage: string | null;
		titleEn: string | null;
		summaryEn: string;
	},
): Promise<void> {
	const now = new Date().toISOString();
	await env.DATABASE.prepare(
		`UPDATE rss_feed_items
		 SET source_language = ?, title_en = ?, summary_en = ?, ai_status = 'complete', updated_at = ?
		 WHERE id = ?`,
	)
		.bind(options.sourceLanguage, options.titleEn, options.summaryEn, now, options.itemId)
		.run();
}

/** Cloudflare Queues `sendBatch` caps each call at 100 messages. */
export async function sendQueueBatches<T>(queue: Queue<T>, messages: T[]): Promise<void> {
	for (let index = 0; index < messages.length; index += QUEUE_BATCH_SIZE) {
		const batch = messages.slice(index, index + QUEUE_BATCH_SIZE);
		await queue.sendBatch(batch.map((body) => ({ body })));
	}
}

export async function queueAiMessages(
	env: Pick<FeedEnv, "RSS_AI_QUEUE">,
	messages: FeedAiMessage[],
): Promise<void> {
	if (messages.length === 0) {
		return;
	}
	await sendQueueBatches(env.RSS_AI_QUEUE, messages);
}

function mapFeedSourceRow(row: FeedSourceRow): FeedSource {
	return {
		id: row.id,
		title: row.title,
		feedUrl: row.feed_url,
		siteUrl: row.site_url,
		isActive: Boolean(row.is_active),
		aiTranslationEnabled: Boolean(row.ai_translation_enabled),
		lastFetchedAt: row.last_fetched_at,
		lastError: row.last_error,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		createdByEmail: row.created_by_email,
		updatedByEmail: row.updated_by_email,
	};
}
