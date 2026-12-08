import { type AnyFeed, type AtomFeed, parseFeed } from "feedsmith";
import { HttpError, parseHttpUrl } from "@/lib/api/http";
import type { ParsedFeedEntry } from "@/lib/feed/types";

export interface FeedDocument {
	title: string | undefined;
	link: string | undefined;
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

export async function fetchFeedText(feedUrl: string): Promise<string> {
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

	return readBoundedText(response, MAX_FEED_BYTES, "Feed response");
}

export async function resolveFeedSourceMetadata(feedUrl: string): Promise<FeedSourceMetadata> {
	const feed = extractFeedDocument(await fetchFeedText(feedUrl), { baseUrl: feedUrl });
	const title = feed.title?.trim();
	if (!title) {
		throw new HttpError(400, "Feed did not provide a title");
	}
	return { title, siteUrl: resolveHttpUrl(feed.link, feedUrl) ?? null };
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
			return {
				title: feed.title?.trim() || undefined,
				link: resolveHttpUrl(feed.link, baseUrl) ?? pickAtomLink(feed.atom?.links, baseUrl),
				entries: (feed.items ?? []).map((item, i) =>
					normalizeEntry(
						{
							id: item.guid?.value,
							title: item.title,
							url: resolveHttpUrl(item.link, baseUrl) ?? pickAtomLink(item.atom?.links, baseUrl),
							summary: item.description || item.content?.encoded,
							authors: [
								...(item.authors?.map((a) => a.name || a.email) ?? []),
								...(item.dc?.creators ?? []),
								item.itunes?.author,
							],
							publishedAt:
								item.pubDate ?? item.dc?.dates?.[0] ?? item.atom?.published ?? item.atom?.updated,
						},
						i,
					),
				),
			};
		}

		case "atom": {
			const { feed } = parsed;
			const feedAuthors = feed.authors?.map((a) => a.name) ?? [];
			return {
				title: feed.title?.value?.trim() || undefined,
				link: pickAtomLink(feed.links, baseUrl),
				entries: (feed.entries ?? []).map((entry, i) =>
					normalizeEntry(
						{
							id: entry.id,
							title: entry.title?.value,
							url: pickAtomLink(entry.links, baseUrl),
							summary: entry.summary?.value || entry.content?.value,
							authors: [
								...(entry.authors?.map((a) => a.name) ?? []),
								...(entry.dc?.creators ?? []),
								...(entry.authors?.length ? [] : feedAuthors),
							],
							publishedAt: entry.published ?? entry.updated,
						},
						i,
					),
				),
			};
		}

		case "rdf": {
			const { feed } = parsed;
			return {
				title: feed.title?.trim() || undefined,
				link: resolveHttpUrl(feed.link, baseUrl),
				entries: (feed.items ?? []).map((item, i) =>
					normalizeEntry(
						{
							id: item.dc?.identifiers?.[0]?.trim() || item.rdf?.about,
							title: item.title,
							url: resolveHttpUrl(item.link, baseUrl),
							summary: item.description || item.content?.encoded,
							authors: item.dc?.creators,
							publishedAt: item.dc?.dates?.[0],
						},
						i,
					),
				),
			};
		}

		case "json": {
			const { feed } = parsed;
			const feedAuthors = feed.authors?.map((a) => a.name) ?? [];
			return {
				title: feed.title?.trim() || undefined,
				link: resolveHttpUrl(feed.home_page_url, baseUrl),
				entries: (feed.items ?? []).map((item, i) =>
					normalizeEntry(
						{
							id: item.id,
							title: item.title,
							url: resolveHttpUrl(item.url ?? item.external_url, baseUrl),
							summary: item.summary || item.content_text || item.content_html,
							authors: item.authors?.length ? item.authors.map((a) => a.name) : feedAuthors,
							publishedAt: item.date_published ?? item.date_modified,
						},
						i,
					),
				),
			};
		}
	}
}

export async function readBoundedText(
	source: Pick<Response, "body" | "headers">,
	maxBytes: number,
	label: string,
	status = 400,
): Promise<string> {
	const tooLarge = () => new HttpError(status, `${label} exceeded maximum size limit`);
	const contentLength = Number(source.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		await source.body?.cancel();
		throw tooLarge();
	}
	if (!source.body) return "";

	const reader = source.body.getReader();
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
				throw tooLarge();
			}
			output += decoder.decode(value, { stream: true });
		}
		return output + decoder.decode();
	} finally {
		reader.releaseLock();
	}
}

function normalizeEntry(
	raw: {
		id?: string | undefined;
		title?: string | undefined;
		url?: string | undefined;
		publishedAt?: string | Date | undefined;
		authors?: (string | undefined)[] | undefined;
		summary?: string | undefined;
	},
	index: number,
): ParsedFeedEntry {
	const title = raw.title?.trim() || "Untitled item";
	const url = raw.url ?? "";
	const summary = raw.summary
		? raw.summary
				.replace(/\r/g, "")
				.replace(/\n{3,}/g, "\n\n")
				.trim() || null
		: null;
	const parsedDate = raw.publishedAt
		? raw.publishedAt instanceof Date
			? raw.publishedAt
			: new Date(raw.publishedAt)
		: null;
	const uniqueAuthors = [
		...new Set((raw.authors ?? []).map((name) => name?.trim()).filter((v): v is string => !!v)),
	];

	return {
		id: raw.id?.trim() || url || `${title}-${index}`,
		title,
		url,
		publishedAt:
			parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null,
		author: uniqueAuthors.length > 0 ? uniqueAuthors.join(", ") : null,
		summary,
	};
}

function resolveHttpUrl(link: string | undefined, baseUrl?: string): string | undefined {
	const raw = link?.trim();
	return raw ? (parseHttpUrl(raw, baseUrl) ?? undefined) : undefined;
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
