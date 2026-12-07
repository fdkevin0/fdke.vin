import { describe, expect, it } from "vitest";
import { renderNoteMarkdown } from "./markdown";

describe("renderNoteMarkdown", () => {
	it("renders basic markdown and GFM syntax to an HTML fragment", async () => {
		const html = await renderNoteMarkdown(
			"> Quote\n\n**bold** *italic* ~~gone~~ `code` https://example.com",
		);
		expect(html).toContain("<blockquote>");
		expect(html).toContain("<strong>bold</strong>");
		expect(html).toContain("<em>italic</em>");
		expect(html).toContain("<del>gone</del>");
		expect(html).toContain("<code>code</code>");
		expect(html).not.toContain("<html");
	});

	it("hardens external links while leaving relative links untouched", async () => {
		const html = await renderNoteMarkdown("[ext](https://example.com) and [local](/notes/)");
		expect(html).toContain(
			'<a href="https://example.com" rel="noreferrer noopener" target="_blank">ext</a>',
		);
		expect(html).toContain('<a href="/notes/">local</a>');
	});

	it("drops raw HTML instead of passing it through unsanitized", async () => {
		const html = await renderNoteMarkdown(
			"hi <script>alert(1)</script> <img src=x onerror=alert(1)> there",
		);
		expect(html).not.toContain("<script>");
		expect(html).not.toContain("<img");
		expect(html).toBe("<p>hi alert(1)  there</p>");
	});
});
