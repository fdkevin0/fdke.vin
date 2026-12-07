export const prerender = false;

import type { APIRoute } from "astro";
import { type Opml, parseOpml } from "feedsmith";
import {
	errorResponse,
	getErrorMessage,
	HttpError,
	jsonError,
	jsonNoStore,
	logApiError,
	requireAccessUser,
} from "@/lib/api/http";
import { getFeedEnv } from "@/lib/feed/runtime";
import { createFeedSource, listFeedSources, sendQueueBatches } from "@/lib/feed/storage";
import type { FeedFetchMessage } from "@/lib/feed/types";

const MAX_OPML_BYTES = 2 * 1024 * 1024;

interface OpmlFeedCandidate {
	feedUrl: string;
	title: string;
	siteUrl: string | null;
}

function normalizeHttpUrl(value: string | undefined): string | null {
	const trimmed = value?.trim();
	if (!trimmed) return null;
	try {
		const url = new URL(trimmed);
		return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
	} catch {
		return null;
	}
}

function collectOpmlFeeds(
	outlines: readonly Opml.Outline<string>[] | undefined,
	seen: Map<string, OpmlFeedCandidate>,
): void {
	if (!outlines) return;

	for (const outline of outlines) {
		const feedUrl = normalizeHttpUrl(outline.xmlUrl ?? outline.url);
		if (feedUrl && !seen.has(feedUrl)) {
			const title = (outline.title || outline.text || "").trim() || new URL(feedUrl).hostname;
			seen.set(feedUrl, {
				feedUrl,
				title,
				siteUrl: normalizeHttpUrl(outline.htmlUrl),
			});
		}
		if (outline.outlines?.length) {
			collectOpmlFeeds(outline.outlines, seen);
		}
	}
}

export const POST: APIRoute = async ({ request, locals }) => {
	const user = requireAccessUser(locals.user);
	if (user instanceof Response) {
		return user;
	}

	try {
		const contentLength = Number(request.headers.get("content-length"));
		if (Number.isFinite(contentLength) && contentLength > MAX_OPML_BYTES) {
			return jsonError(413, "OPML file exceeded maximum size limit");
		}

		const xml = await request.text();
		if (!xml.trim()) {
			return jsonError(400, "Missing OPML content");
		}
		if (new TextEncoder().encode(xml).byteLength > MAX_OPML_BYTES) {
			return jsonError(413, "OPML file exceeded maximum size limit");
		}

		let document: Opml.Document<string>;
		try {
			document = parseOpml(xml);
		} catch {
			return jsonError(400, "Invalid OPML file");
		}

		const candidates = new Map<string, OpmlFeedCandidate>();
		collectOpmlFeeds(document.body?.outlines, candidates);
		if (candidates.size === 0) {
			return jsonError(400, "No valid feed URLs found in OPML");
		}

		const env = await getFeedEnv();
		const existing = await listFeedSources(env);
		const knownUrls = new Set(
			existing
				.map((feed) => normalizeHttpUrl(feed.feedUrl) ?? feed.feedUrl)
				.filter((url): url is string => Boolean(url)),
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

		if (queuedMessages.length > 0) {
			await sendQueueBatches(env.RSS_FETCH_QUEUE, queuedMessages);
		}

		return jsonNoStore({ imported, skipped, failed });
	} catch (error) {
		logApiError("feed.import-opml", error, { user: user.email });
		return errorResponse(error, getErrorMessage(error, "Failed to import OPML"));
	}
};
