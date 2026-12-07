import rehypeExternalLinks from "rehype-external-links";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

/**
 * Render a D1 Note's markdown `content` to HTML at request time.
 *
 * Uses a minimal unified pipeline instead of `@astrojs/markdown-remark` so the
 * Worker bundle does not pull in Shiki WASM or language grammars. The frozen
 * processor is created once per isolate and reused across Note rendering and
 * ActivityPub delivery.
 */
const processor = unified()
	.use(remarkParse)
	.use(remarkGfm)
	.use(remarkRehype)
	.use(rehypeExternalLinks, { rel: ["noreferrer", "noopener"], target: "_blank" })
	.use(rehypeStringify)
	.freeze();

/** Render note markdown to an HTML fragment (no surrounding `<html>`). */
export async function renderNoteMarkdown(markdown: string): Promise<string> {
	const file = await processor.process(markdown);
	return String(file);
}
