import { getErrorMessage, HttpError } from "@/lib/api/http";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";
import { sha256Hex } from "@/lib/crypto";
import type { FeedSourceInput } from "@/lib/feed/request";
import type { FeedReadingItem, FeedSource, ParsedFeedEntry } from "@/lib/feed/types";

const FEED_SOURCE_INSERT_COLUMNS =
	"id, title, feed_url, site_url, is_active, ai_translation_enabled, last_fetched_at, last_error, created_at, updated_at, created_by_email, updated_by_email";

const FEED_SOURCE_SELECT = `id, title, feed_url AS feedUrl, site_url AS siteUrl,
	is_active AS isActive, ai_translation_enabled AS aiTranslationEnabled,
	last_fetched_at AS lastFetchedAt, last_error AS lastError,
	created_at AS createdAt, updated_at AS updatedAt,
	created_by_email AS createdByEmail, updated_by_email AS updatedByEmail`;

const QUEUE_BATCH_SIZE = 100;
export const VISIBILITY_WINDOW_MS = 24 * 60 * 60 * 1000;

type RawFeedSource = Omit<FeedSource, "isActive" | "aiTranslationEnabled"> & {
	isActive: number | boolean;
	aiTranslationEnabled: number | boolean;
};

function toFeedSource(row: RawFeedSource): FeedSource {
	return {
		...row,
		isActive: Boolean(row.isActive),
		aiTranslationEnabled: Boolean(row.aiTranslationEnabled),
	};
}

export async function listFeedSources(
	env: Pick<Env, "DATABASE">,
	options?: { activeOnly?: boolean },
): Promise<FeedSource[]> {
	const where = options?.activeOnly ? "WHERE is_active = 1" : "";
	const result = await env.DATABASE.prepare(
		`SELECT ${FEED_SOURCE_SELECT} FROM rss_feeds ${where} ORDER BY updated_at DESC`,
	).all<RawFeedSource>();
	return (result.results ?? []).map(toFeedSource);
}

export async function createFeedSource(
	env: Pick<Env, "DATABASE">,
	input: FeedSourceInput,
	user: CloudflareAccessUser,
): Promise<FeedSource> {
	const now = new Date().toISOString();
	const id = crypto.randomUUID();
	try {
		const row = await env.DATABASE.prepare(
			`INSERT INTO rss_feeds (${FEED_SOURCE_INSERT_COLUMNS})
			 VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)
			 RETURNING ${FEED_SOURCE_SELECT}`,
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
			.first<RawFeedSource>();
		if (!row) throw new Error("Failed to create feed source");
		return toFeedSource(row);
	} catch (error) {
		const message = getErrorMessage(error, "");
		if (message.includes("UNIQUE constraint failed") || message.includes("rss_feeds.feed_url")) {
			throw new HttpError(409, "Feed source already exists");
		}
		throw error;
	}
}

export async function updateFeedSource(
	env: Pick<Env, "DATABASE">,
	id: string,
	input: FeedSourceInput,
	user: CloudflareAccessUser,
): Promise<FeedSource | null> {
	const row = await env.DATABASE.prepare(
		`UPDATE rss_feeds
		 SET title = ?, feed_url = ?, site_url = ?, is_active = ?, ai_translation_enabled = ?, updated_at = ?, updated_by_email = ?
		 WHERE id = ?
		 RETURNING ${FEED_SOURCE_SELECT}`,
	)
		.bind(
			input.title,
			input.feedUrl,
			input.siteUrl,
			input.isActive ? 1 : 0,
			input.aiTranslationEnabled ? 1 : 0,
			new Date().toISOString(),
			user.email,
			id,
		)
		.first<RawFeedSource>();
	return row ? toFeedSource(row) : null;
}

export async function deleteFeedSource(env: Pick<Env, "DATABASE">, id: string): Promise<boolean> {
	const result = await env.DATABASE.prepare("DELETE FROM rss_feeds WHERE id = ?").bind(id).run();
	return (result.meta.changes ?? 0) > 0;
}

export async function countFailedFeedItemsForAiRetry(env: Pick<Env, "DATABASE">): Promise<number> {
	const row = await env.DATABASE.prepare(
		`SELECT COUNT(*) AS total FROM rss_feed_items
		 WHERE ai_status = 'failed' AND summary IS NOT NULL AND TRIM(summary) != ''`,
	).first<{ total: number }>();
	return Number(row?.total ?? 0);
}

export async function retryFailedFeedItemsAi(
	env: Pick<Env, "DATABASE" | "RSS_AI_QUEUE">,
): Promise<number> {
	const result = await env.DATABASE.prepare(
		`UPDATE rss_feed_items SET ai_status = 'pending', updated_at = ?
		 WHERE ai_status = 'failed' AND summary IS NOT NULL AND TRIM(summary) != ''
		 RETURNING id`,
	)
		.bind(new Date().toISOString())
		.all<{ id: string }>();

	const items = result.results ?? [];
	await sendQueueBatches(
		env.RSS_AI_QUEUE,
		items.map((item) => ({ itemId: item.id })),
	);
	return items.length;
}

export async function listVisibleFeedItems(env: Pick<Env, "DATABASE">): Promise<FeedReadingItem[]> {
	const nowMs = Date.now();
	const result = await env.DATABASE.prepare(
		`SELECT items.id AS itemId, items.feed_id AS feedId, feeds.title AS feedTitle,
		 items.title, items.title_en AS titleEn, items.url, items.published_at AS publishedAt,
		 items.visible_until AS visibleUntil, COALESCE(items.click_count, 0) AS clickCount,
		 items.source_language AS sourceLanguage, items.summary_en AS summaryEn, items.summary
		 FROM rss_feed_items AS items
		 JOIN rss_feeds AS feeds ON feeds.id = items.feed_id
		 WHERE items.visible_until > ?1
		    OR (items.visible_until IS NULL AND items.created_at > ?2)
		 ORDER BY COALESCE(items.published_at, items.created_at) DESC`,
	)
		.bind(new Date(nowMs).toISOString(), new Date(nowMs - VISIBILITY_WINDOW_MS).toISOString())
		.all<FeedReadingItem>();
	return result.results ?? [];
}

export async function extendFeedItemVisibility(
	env: Pick<Env, "DATABASE">,
	itemId: string,
	visibleUntil: string,
): Promise<number | null> {
	const row = await env.DATABASE.prepare(
		`UPDATE rss_feed_items
		 SET visible_until = ?, click_count = COALESCE(click_count, 0) + 1, updated_at = ?
		 WHERE id = ?
		 RETURNING click_count AS clickCount`,
	)
		.bind(visibleUntil, new Date().toISOString(), itemId)
		.first<{ clickCount: number }>();
	return row ? Number(row.clickCount ?? 0) : null;
}

export async function recordFeedFetchResult(
	env: Pick<Env, "DATABASE">,
	feedId: string,
	error?: string,
): Promise<void> {
	const now = new Date().toISOString();
	const stmt =
		error === undefined
			? env.DATABASE.prepare(
					"UPDATE rss_feeds SET last_fetched_at = ?, last_error = NULL, updated_at = ? WHERE id = ?",
				).bind(now, now, feedId)
			: env.DATABASE.prepare(
					"UPDATE rss_feeds SET last_error = ?, updated_at = ? WHERE id = ?",
				).bind(error.slice(0, 500), now, feedId);
	await stmt.run();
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
	env: Pick<Env, "DATABASE">,
	options: {
		feedId: string;
		aiTranslationEnabled: boolean;
		entries: ParsedFeedEntry[];
	},
): Promise<{ itemId: string; shouldQueueAi: boolean }[]> {
	if (options.entries.length === 0) return [];

	const nowMs = Date.now();
	const now = new Date(nowMs).toISOString();
	const visibleUntil = new Date(nowMs + VISIBILITY_WINDOW_MS).toISOString();
	const hashes = await Promise.all(
		options.entries.map((entry) => sha256Hex(`${options.feedId}:${entry.id}`)),
	);

	const statements = options.entries.map((entry, index) => {
		const guidHash = hashes[index] as string;
		const summary = entry.summary?.trim() || null;
		const translate = options.aiTranslationEnabled;
		return env.DATABASE.prepare(UPSERT_FEED_ENTRY_SQL).bind(
			guidHash,
			options.feedId,
			guidHash,
			entry.title,
			translate ? null : entry.title,
			entry.url,
			entry.author,
			entry.publishedAt,
			translate ? null : "en",
			summary,
			translate ? null : summary,
			summary && translate ? "pending" : "skipped",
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
	env: Pick<Env, "DATABASE">,
	itemId: string,
): Promise<{ itemId: string; title: string; url: string; summary: string | null } | null> {
	return env.DATABASE.prepare(
		"SELECT id AS itemId, title, url, summary FROM rss_feed_items WHERE id = ?",
	)
		.bind(itemId)
		.first();
}

export async function setFeedItemAiStatus(
	env: Pick<Env, "DATABASE">,
	itemId: string,
	status: "processing" | "failed",
): Promise<void> {
	await env.DATABASE.prepare("UPDATE rss_feed_items SET ai_status = ?, updated_at = ? WHERE id = ?")
		.bind(status, new Date().toISOString(), itemId)
		.run();
}

export async function recordFeedItemAiResult(
	env: Pick<Env, "DATABASE">,
	options: {
		itemId: string;
		sourceLanguage: string | null;
		titleEn: string | null;
		summaryEn: string;
	},
): Promise<void> {
	await env.DATABASE.prepare(
		`UPDATE rss_feed_items
		 SET source_language = ?, title_en = ?, summary_en = ?, ai_status = 'complete', updated_at = ?
		 WHERE id = ?`,
	)
		.bind(
			options.sourceLanguage,
			options.titleEn,
			options.summaryEn,
			new Date().toISOString(),
			options.itemId,
		)
		.run();
}

/** Cloudflare Queues `sendBatch` caps each call at 100 messages. */
export async function sendQueueBatches<T>(queue: Queue<T>, messages: T[]): Promise<void> {
	for (let index = 0; index < messages.length; index += QUEUE_BATCH_SIZE) {
		const batch = messages.slice(index, index + QUEUE_BATCH_SIZE);
		await queue.sendBatch(batch.map((body) => ({ body })));
	}
}
