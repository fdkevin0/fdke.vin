import { type AnyFeed, type AtomFeed, parseFeed } from "feedsmith";
import { HttpError, parseHttpUrl, readBoundedBytes } from "@/lib/api/http";
import type { ParsedFeedEntry } from "@/lib/feed/types";

export const FEED_USER_AGENT = "fdke.vin feed bot/1.0 (+https://fdke.vin)";
const FEED_FETCH_TIMEOUT_MS = 15_000;
const MAX_FEED_BYTES = 5 * 1024 * 1024;
const FEED_ACCEPT_HEADER =
	"application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml;q=0.9, */*;q=0.8";

interface RawEntry {
	id?: string | undefined;
	title?: string | undefined;
	url?: string | undefined;
	publishedAt?: string | Date | undefined;
	authors?: (string | undefined)[] | undefined;
	summary?: string | undefined;
}

export async function fetchFeedText(feedUrl: string): Promise<string> {
	const response = await fetch(feedUrl, {
		headers: { "user-agent": FEED_USER_AGENT, accept: FEED_ACCEPT_HEADER },
		signal: AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS),
	});
	if (!response.ok) throw new HttpError(400, `Feed request failed with ${response.status}`);
	return readBoundedText(response, MAX_FEED_BYTES, "Feed response");
}

export async function readBoundedText(
	source: Pick<Response, "body" | "headers">,
	maxBytes: number,
	label: string,
	status = 400,
): Promise<string> {
	const bytes = await readBoundedBytes(source, maxBytes);
	if (!bytes) throw new HttpError(status, `${label} exceeded maximum size limit`);
	return new TextDecoder().decode(bytes);
}

export function extractFeedDocument(
	input: string,
	options: { baseUrl?: string } = {},
): { title: string | undefined; link: string | undefined; entries: ParsedFeedEntry[] } {
	let parsed: AnyFeed<string>;
	try {
		parsed = parseFeed(input);
	} catch {
		throw new HttpError(400, "Feed does not contain supported item nodes");
	}
	const { baseUrl } = options;
	const doc = <T>(
		title: string | undefined,
		link: string | undefined,
		items: T[] | undefined,
		map: (item: T) => RawEntry,
	) => ({
		title: title?.trim() || undefined,
		link,
		entries: (items ?? []).map((item, i) => normalizeEntry(map(item), i)),
	});

	switch (parsed.format) {
		case "rss": {
			const { feed } = parsed;
			return doc(
				feed.title,
				resolveHttpUrl(feed.link, baseUrl) ?? pickAtomLink(feed.atom?.links, baseUrl),
				feed.items,
				(item) => ({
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
				}),
			);
		}
		case "atom": {
			const { feed } = parsed;
			const feedAuthors = feed.authors?.map((a) => a.name) ?? [];
			return doc(feed.title?.value, pickAtomLink(feed.links, baseUrl), feed.entries, (entry) => ({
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
			}));
		}
		case "rdf": {
			const { feed } = parsed;
			return doc(feed.title, resolveHttpUrl(feed.link, baseUrl), feed.items, (item) => ({
				id: item.dc?.identifiers?.[0]?.trim() || item.rdf?.about,
				title: item.title,
				url: resolveHttpUrl(item.link, baseUrl),
				summary: item.description || item.content?.encoded,
				authors: item.dc?.creators,
				publishedAt: item.dc?.dates?.[0],
			}));
		}
		case "json": {
			const { feed } = parsed;
			const feedAuthors = feed.authors?.map((a) => a.name) ?? [];
			return doc(feed.title, resolveHttpUrl(feed.home_page_url, baseUrl), feed.items, (item) => ({
				id: item.id,
				title: item.title,
				url: resolveHttpUrl(item.url ?? item.external_url, baseUrl),
				summary: item.summary || item.content_text || item.content_html,
				authors: item.authors?.length ? item.authors.map((a) => a.name) : feedAuthors,
				publishedAt: item.date_published ?? item.date_modified,
			}));
		}
	}
}

function normalizeEntry(raw: RawEntry, index: number): ParsedFeedEntry {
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

export function resolveHttpUrl(link: string | undefined, baseUrl?: string): string | undefined {
	const raw = link?.trim();
	return raw ? (parseHttpUrl(raw, baseUrl) ?? undefined) : undefined;
}

function pickAtomLink(
	links: AtomFeed.Link<string>[] | undefined,
	baseUrl?: string,
): string | undefined {
	if (!links?.length) return undefined;
	// RFC 4287 defaults an omitted `rel` to "alternate". Prefer alternate links over `rel="self"`.
	const preferred =
		links.find((link) => !link.rel || link.rel === "alternate") ??
		links.find((link) => link.rel !== "self") ??
		links[0];
	return resolveHttpUrl(preferred?.href, baseUrl);
}
