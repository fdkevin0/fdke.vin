import { type CollectionEntry, getCollection } from "astro:content";
import { DEFAULT_SITE_LANG, type SiteLang } from "@/lib/i18n";
import { resolvePostsByLang, validatePosts } from "@/lib/post";

export const getAllPosts = async (): Promise<CollectionEntry<"post">[]> =>
	validatePosts(
		await getCollection("post", ({ data }) => (import.meta.env.PROD ? !data.draft : true)),
	);

export const getPostsByLang = async (lang: SiteLang = DEFAULT_SITE_LANG) =>
	resolvePostsByLang(await getAllPosts(), lang).sort(
		(a, b) => b.data.publishDate.getTime() - a.data.publishDate.getTime(),
	);

export function paginate<T>(items: T[], page: number, pageSize = 10) {
	const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
	if (page < 1 || page > totalPages) return null;
	return { items: items.slice((page - 1) * pageSize, page * pageSize), totalPages };
}

export function getUniqueTagsWithCount(posts: CollectionEntry<"post">[]): [string, number][] {
	const counts = new Map<string, number>();
	for (const post of posts) {
		for (const tag of post.data.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
	}
	return [...counts].sort((a, b) => b[1] - a[1]);
}
