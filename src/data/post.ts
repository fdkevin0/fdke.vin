import { type CollectionEntry, getCollection } from "astro:content";
import { DEFAULT_SITE_LANG, type SiteLang } from "@/lib/i18n";
import { resolvePostsByLang, validatePosts } from "@/lib/post";

export async function getAllPosts(): Promise<CollectionEntry<"post">[]> {
	const posts = await getCollection("post", ({ data }) =>
		import.meta.env.PROD ? !data.draft : true,
	);
	return validatePosts(posts);
}

export async function getPostsByLang(lang: SiteLang = DEFAULT_SITE_LANG) {
	return resolvePostsByLang(await getAllPosts(), lang).sort(
		(a, b) => b.data.publishDate.getTime() - a.data.publishDate.getTime(),
	);
}

export async function getTagMeta(tag: string): Promise<CollectionEntry<"tag"> | undefined> {
	return (await getCollection("tag", (entry) => entry.id === tag))[0];
}

export function paginate<T>(items: T[], page: number, pageSize = 10) {
	const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
	if (page < 1 || page > totalPages) return null;
	return { items: items.slice((page - 1) * pageSize, page * pageSize), totalPages };
}

export const groupPostsByYear = (posts: CollectionEntry<"post">[]) =>
	Object.groupBy(posts, (post) => post.data.publishDate.getFullYear().toString());

export const getUniqueTags = (posts: CollectionEntry<"post">[]) => [
	...new Set(posts.flatMap((post) => post.data.tags)),
];

export function getUniqueTagsWithCount(posts: CollectionEntry<"post">[]): [string, number][] {
	const counts = new Map<string, number>();
	for (const post of posts) {
		for (const tag of post.data.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
	}
	return [...counts].sort((a, b) => b[1] - a[1]);
}
