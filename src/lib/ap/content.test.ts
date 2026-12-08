import { describe, expect, it } from "vitest";
import { renderNoteMarkdown, sanitizeRemoteHtml } from "@/lib/ap/content";

describe("content rendering & sanitization", () => {
	it("renders GFM markdown, hardens external links, and strips raw HTML", async () => {
		const gfm = await renderNoteMarkdown("> Quote\n\n**bold** *italic* ~~gone~~ `code`");
		expect(gfm).toContain("<blockquote>");
		expect(gfm).toContain(
			"<strong>bold</strong> <em>italic</em> <del>gone</del> <code>code</code>",
		);
		expect(gfm).not.toContain("<html");

		const links = await renderNoteMarkdown("[ext](https://example.com) and [local](/notes/)");
		expect(links).toContain(
			'<a href="https://example.com" rel="noreferrer noopener" target="_blank">ext</a>',
		);
		expect(links).toContain('<a href="/notes/">local</a>');

		expect(
			await renderNoteMarkdown("hi <script>alert(1)</script> <img src=x onerror=alert(1)> there"),
		).toBe("<p>hi alert(1)  there</p>");
	});

	it("sanitizes remote HTML, stripping XSS vectors and img elements", async () => {
		expect(
			await sanitizeRemoteHtml('<p>Hi <strong>b</strong> <a href="https://example.com">x</a></p>'),
		).toBe('<p>Hi <strong>b</strong> <a href="https://example.com">x</a></p>');
		const dirty = await sanitizeRemoteHtml(
			'<p onclick="x()">ok<img src="https://evil.example/a.png"></p><script>alert(1)</script><a href="javascript:alert(1)">a</a><iframe src="https://evil.example"></iframe><style>*{}</style>',
		);
		expect(dirty).not.toMatch(/<script|<img|<iframe|<style|onclick|javascript:/i);
		expect(dirty).toContain("<p>ok</p>");
		expect(await sanitizeRemoteHtml("")).toBe("");
		expect(await sanitizeRemoteHtml("   ")).toBe("");
	});
});
