import { describe, expect, it } from "vitest";
import { HttpError } from "@/lib/api/http";
import { extractFeedDocument } from "@/lib/feed/extractor";

describe("extractFeedDocument", () => {
	it("parses RSS 2.0 with content:encoded fallback and dc:creator", () => {
		const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Example RSS</title>
    <link>https://example.com/</link>
    <description>Daily updates</description>
    <item>
      <title>First Post</title>
      <link>/posts/first</link>
      <guid>guid-1</guid>
      <pubDate>Thu, 19 Mar 2026 12:00:00 GMT</pubDate>
      <dc:creator>Alice</dc:creator>
      <content:encoded><![CDATA[<p>Full body from content:encoded</p>]]></content:encoded>
    </item>
  </channel>
</rss>`;

		const doc = extractFeedDocument(rss, { baseUrl: "https://example.com/rss.xml" });

		expect(doc.title).toBe("Example RSS");
		expect(doc.link).toBe("https://example.com/");
		expect(doc.entries).toEqual([
			{
				id: "guid-1",
				title: "First Post",
				url: "https://example.com/posts/first",
				publishedAt: "2026-03-19T12:00:00.000Z",
				author: "Alice",
				summary: "<p>Full body from content:encoded</p>",
			},
		]);
	});

	it("parses Atom 1.0 with xmlns, multiple links, numeric titles, and content fallback", () => {
		const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>2026</title>
  <link href="https://atom.example/feed.xml" rel="self"/>
  <link href="https://atom.example/" rel="alternate"/>
  <updated>2026-03-20T08:30:00Z</updated>
  <id>urn:uuid:feed-1</id>
  <entry>
    <title>42</title>
    <link href="https://atom.example/entries/42.atom" rel="self"/>
    <link href="/posts/42" rel="alternate"/>
    <id>urn:uuid:entry-42</id>
    <published>2026-03-20T08:00:00Z</published>
    <updated>2026-03-20T08:30:00Z</updated>
    <author><name>Bob</name></author>
    <content type="html">&lt;p&gt;Atom content fallback&lt;/p&gt;</content>
  </entry>
</feed>`;

		const doc = extractFeedDocument(atom, { baseUrl: "https://atom.example/feed.xml" });

		expect(doc.title).toBe("2026");
		expect(doc.link).toBe("https://atom.example/");
		expect(doc.entries).toEqual([
			{
				id: "urn:uuid:entry-42",
				title: "42",
				url: "https://atom.example/posts/42",
				publishedAt: "2026-03-20T08:00:00.000Z",
				author: "Bob",
				summary: "<p>Atom content fallback</p>",
			},
		]);
	});

	it("parses JSON Feed 1.1 with authors[] and content_text fallback", () => {
		const jsonFeed = JSON.stringify({
			version: "https://jsonfeed.org/version/1.1",
			title: "JSON Feed Blog",
			home_page_url: "https://json.example/",
			items: [
				{
					id: "jf-1",
					url: "/articles/1",
					title: "Hello JSON Feed",
					content_text: "Line one\r\n\r\n\r\nLine two",
					date_published: "2026-03-21T00:00:00Z",
					authors: [{ name: "Carol" }, { name: "Dave" }],
				},
			],
		});

		const doc = extractFeedDocument(jsonFeed, { baseUrl: "https://json.example/feed.json" });

		expect(doc.title).toBe("JSON Feed Blog");
		expect(doc.link).toBe("https://json.example/");
		expect(doc.entries).toEqual([
			{
				id: "jf-1",
				title: "Hello JSON Feed",
				url: "https://json.example/articles/1",
				publishedAt: "2026-03-21T00:00:00.000Z",
				author: "Carol, Dave",
				summary: "Line one\n\nLine two",
			},
		]);
	});

	it("throws HttpError(400) for unsupported feed documents", () => {
		expect(() => extractFeedDocument("<html><body>Not a feed</body></html>")).toThrow(HttpError);
	});
});
