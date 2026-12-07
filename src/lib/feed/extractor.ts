import { type AnyFeed, type AtomFeed, parseFeed } from "feedsmith";
import { HttpError } from "@/lib/api/http";
import type { ParsedFeedEntry } from "@/lib/feed/types";

export interface FeedDocument {
	title: string | undefined;
	link: string | undefined;
	description: string | undefined;
	generator: string | undefined;
	language: string | undefined;
	published: string | undefined;
	entries: ParsedFeedEntry[];
}

export interface FeedSourceMetadata {
	title: string;
	siteUrl: string | null;
}

export const FEED_USER_AGENT = "fdke.vin feed bot/1.0 (+https://fdke.vin)";
const FEED_FETCH_TIMEOUT_MS = 15_000;
const MAX_FEED_BYTES = 5 * 1024 * 1024;
const FEED_ACCEPT_HEADER =
	"application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml;q=0.9, */*;q=0.8";

export async function fetchFeedText(
	feedUrl: string,
): Promise<{ text: string; contentType: string | null }> {
	const response = await fetch(feedUrl, {
		headers: {
			"user-agent": FEED_USER_AGENT,
			accept: FEED_ACCEPT_HEADER,
		},
		signal: AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS),
	});

	if (!response.ok) {
		throw new HttpError(400, `Feed request failed with ${response.status}`);
	}

	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > MAX_FEED_BYTES) {
		await response.body?.cancel();
		throw new HttpError(400, "Feed response exceeded maximum size limit");
	}

	const text = await readBoundedText(response, MAX_FEED_BYTES);
	return {
		text,
		contentType: response.headers.get("content-type"),
	};
}

export async function resolveFeedSourceMetadata(feedUrl: string): Promise<FeedSourceMetadata> {
	const { text } = await fetchFeedText(feedUrl);
	const feed = extractFeedDocument(text, { baseUrl: feedUrl });
	const title = feed.title?.trim();

	if (!title) {
		throw new HttpError(400, "Feed did not provide a title");
	}

	return {
		title,
		siteUrl: resolveHttpUrl(feed.link, feedUrl) ?? null,
	};
}

export function extractFeedDocument(
	input: string,
	options: { baseUrl?: string } = {},
): FeedDocument {
	let parsed: AnyFeed<string>;
	try {
		parsed = parseFeed(input);
	} catch {
		throw new HttpError(400, "Feed does not contain supported item nodes");
	}

	const { baseUrl } = options;

	switch (parsed.format) {
		case "rss": {
			const { feed } = parsed;
			const entries: ParsedFeedEntry[] = (feed.items ?? []).map((item, index) => {
				const title = item.title?.trim() || "Untitled item";
				const url =
					resolveHttpUrl(item.link, baseUrl) ?? pickAtomLink(item.atom?.links, baseUrl) ?? "";
				const id = item.guid?.value?.trim() || url || `${title}-${index}`;
				const summary = normalizeSummary(item.description || item.content?.encoded);
				const author = joinAuthors([
					...(item.authors?.map((a) => a.name || a.email) ?? []),
					...(item.dc?.creators ?? []),
					item.itunes?.author,
				]);
				const publishedAt = normalizeDate(
					item.pubDate ?? item.dc?.dates?.[0] ?? item.atom?.published ?? item.atom?.updated,
				);
				return { id, title, url, publishedAt, author, summary };
			});

			return {
				title: feed.title?.trim() || undefined,
				link: resolveHttpUrl(feed.link, baseUrl) ?? pickAtomLink(feed.atom?.links, baseUrl),
				description: feed.description?.trim() || undefined,
				generator: feed.generator?.trim() || undefined,
				language: feed.language?.trim() || undefined,
				published: normalizeDate(feed.lastBuildDate ?? feed.pubDate) ?? undefined,
				entries,
			};
		}

		case "atom": {
			const { feed } = parsed;
			const feedAuthors = feed.authors?.map((a) => a.name) ?? [];
			const entries: ParsedFeedEntry[] = (feed.entries ?? []).map((entry, index) => {
				const title = entry.title?.value?.trim() || "Untitled item";
				const url = pickAtomLink(entry.links, baseUrl) ?? "";
				const id = entry.id?.trim() || url || `${title}-${index}`;
				const summary = normalizeSummary(entry.summary?.value || entry.content?.value);
				const author = joinAuthors([
					...(entry.authors?.map((a) => a.name) ?? []),
					...(entry.dc?.creators ?? []),
					...(entry.authors?.length ? [] : feedAuthors),
				]);
				const publishedAt = normalizeDate(entry.published ?? entry.updated);
				return { id, title, url, publishedAt, author, summary };
			});

			return {
				title: feed.title?.value?.trim() || undefined,
				link: pickAtomLink(feed.links, baseUrl),
				description: feed.subtitle?.value?.trim() || undefined,
				generator: feed.generator?.text?.trim() || undefined,
				language: feed.xml?.lang?.trim() || undefined,
				published: normalizeDate(feed.updated) ?? undefined,
				entries,
			};
		}

		case "rdf": {
			const { feed } = parsed;
			const entries: ParsedFeedEntry[] = (feed.items ?? []).map((item, index) => {
				const title = item.title?.trim() || "Untitled item";
				const url = resolveHttpUrl(item.link, baseUrl) ?? "";
				const id =
					item.dc?.identifiers?.[0]?.trim() ||
					item.rdf?.about?.trim() ||
					url ||
					`${title}-${index}`;
				const summary = normalizeSummary(item.description || item.content?.encoded);
				const author = joinAuthors(item.dc?.creators ?? []);
				const publishedAt = normalizeDate(item.dc?.dates?.[0]);
				return { id, title, url, publishedAt, author, summary };
			});

			return {
				title: feed.title?.trim() || undefined,
				link: resolveHttpUrl(feed.link, baseUrl),
				description: feed.description?.trim() || undefined,
				generator: undefined,
				language: feed.dc?.languages?.[0]?.trim() || undefined,
				published: normalizeDate(feed.dc?.dates?.[0]) ?? undefined,
				entries,
			};
		}

		case "json": {
			const { feed } = parsed;
			const feedAuthors = feed.authors?.map((a) => a.name) ?? [];
			const entries: ParsedFeedEntry[] = (feed.items ?? []).map((item, index) => {
				const title = item.title?.trim() || "Untitled item";
				const url = resolveHttpUrl(item.url ?? item.external_url, baseUrl) ?? "";
				const id = item.id?.trim() || url || `${title}-${index}`;
				const summary = normalizeSummary(item.summary || item.content_text || item.content_html);
				const author = joinAuthors(
					item.authors?.length ? item.authors.map((a) => a.name) : feedAuthors,
				);
				const publishedAt = normalizeDate(item.date_published ?? item.date_modified);
				return { id, title, url, publishedAt, author, summary };
			});

			return {
				title: feed.title?.trim() || undefined,
				link: resolveHttpUrl(feed.home_page_url, baseUrl),
				description: feed.description?.trim() || undefined,
				generator: undefined,
				language: feed.language?.trim() || undefined,
				published: undefined,
				entries,
			};
		}
	}
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
	if (!response.body) {
		return "";
	}

	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let total = 0;
	let output = "";

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel();
				throw new HttpError(400, "Feed response exceeded maximum size limit");
			}
			output += decoder.decode(value, { stream: true });
		}
		output += decoder.decode();
	} finally {
		reader.releaseLock();
	}

	return output;
}

function resolveHttpUrl(link: string | undefined, baseUrl?: string): string | undefined {
	const raw = link?.trim();
	if (!raw) return undefined;

	try {
		const url = baseUrl ? new URL(raw, baseUrl) : new URL(raw);
		return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
	} catch {
		return undefined;
	}
}

function pickAtomLink(
	links: AtomFeed.Link<string>[] | undefined,
	baseUrl?: string,
): string | undefined {
	if (!links?.length) return undefined;

	// RFC 4287 defaults an omitted `rel` to "alternate". Prefer alternate links
	// over `rel="self"` feed links, falling back to any other valid link.
	const preferred =
		links.find((link) => !link.rel || link.rel === "alternate") ??
		links.find((link) => link.rel !== "self") ??
		links[0];

	return resolveHttpUrl(preferred?.href, baseUrl);
}

function normalizeSummary(value: string | undefined): string | null {
	if (!value) return null;
	const normalized = value
		.replace(/\r/g, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return normalized || null;
}

function normalizeDate(value: string | Date | undefined): string | null {
	if (!value) return null;
	const parsed = value instanceof Date ? value : new Date(value);
	return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function joinAuthors(names: (string | undefined)[]): string | null {
	const unique = [...new Set(names.map((name) => name?.trim()).filter((v): v is string => !!v))];
	return unique.length > 0 ? unique.join(", ") : null;
}
