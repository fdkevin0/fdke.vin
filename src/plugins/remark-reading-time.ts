import { toString as mdastToString } from "mdast-util-to-string";
import getReadingTime from "reading-time";

export function remarkReadingTime() {
	// @ts-expect-error:next-line
	return (tree, { data }) => {
		data.astro.frontmatter.readingTime = getReadingTime(mdastToString(tree)).text;
	};
}
