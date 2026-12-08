import rehypeExternalLinks from "rehype-external-links";
import rehypeParse from "rehype-parse";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

const markdownProcessor = unified()
	.use(remarkParse)
	.use(remarkGfm)
	.use(remarkRehype)
	.use(rehypeExternalLinks, { rel: ["noreferrer", "noopener"], target: "_blank" })
	.use(rehypeStringify)
	.freeze();

/** GitHub-safe allowlist minus `<img>` (remote images/avatars are proxied via R2, never hotlinked). */
const sanitizeProcessor = unified()
	.use(rehypeParse, { fragment: true })
	.use(rehypeSanitize, {
		...defaultSchema,
		tagNames: (defaultSchema.tagNames ?? []).filter((tag) => tag !== "img"),
	})
	.use(rehypeStringify)
	.freeze();

export async function renderNoteMarkdown(markdown: string): Promise<string> {
	return String(await markdownProcessor.process(markdown));
}

export async function sanitizeRemoteHtml(html: string): Promise<string> {
	if (!html?.trim()) return "";
	return String(await sanitizeProcessor.process(html));
}
