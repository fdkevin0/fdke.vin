import { DEFAULT_SITE_LANG, SITE_LANGS, type SiteLang, withSiteLangQuery } from "@/lib/i18n";

const POST_ID_PATTERN = /^(\d{4}-\d{2}-\d{2})-(.+)-([a-z]{2,3})$/;

export interface PostRef {
	id: string;
	data: { lang: SiteLang };
}

export function parsePostId(id: string) {
	const match = id.match(POST_ID_PATTERN);
	if (!match?.[1] || !match[2] || !match[3]) {
		throw new Error(`Post "${id}" must follow the "{date}-{slug}-{lang}" naming convention.`);
	}
	return { date: match[1], lang: match[3], slug: match[2] };
}

export const getPostSlug = (post: Pick<PostRef, "id">) => parsePostId(post.id).slug;

export const getPostPath = (post: PostRef, explicit = false) =>
	withSiteLangQuery(`/posts/${getPostSlug(post)}/`, post.data.lang, explicit);

export function validatePosts<T extends PostRef>(posts: T[]): T[] {
	const seen = new Set<string>();
	for (const post of posts) {
		const { slug, lang } = parsePostId(post.id);
		if (post.data.lang !== lang) {
			throw new Error(
				`Post "${post.id}" has lang "${post.data.lang}" but filename lang "${lang}".`,
			);
		}
		const key = `${slug}:${post.data.lang}`;
		if (seen.has(key)) throw new Error(`Duplicate post locale entry "${key}".`);
		seen.add(key);
	}
	return posts;
}

export const getPostFallbackLangs = (lang: SiteLang): SiteLang[] => [
	...new Set([lang, DEFAULT_SITE_LANG, ...SITE_LANGS]),
];

function pickPostByLangPriority<T extends PostRef>(posts: T[], lang: SiteLang) {
	for (const candidate of getPostFallbackLangs(lang)) {
		const match = posts.find((post) => post.data.lang === candidate);
		if (match) return match;
	}
	return undefined;
}

export function resolvePostsByLang<T extends PostRef>(posts: T[], lang: SiteLang): T[] {
	return Object.values(Object.groupBy(posts, getPostSlug)).flatMap((group) => {
		const picked = group && pickPostByLangPriority(group, lang);
		return picked ? [picked] : [];
	});
}

export const resolvePostBySlug = <T extends PostRef>(posts: T[], lang: SiteLang, slug: string) =>
	pickPostByLangPriority(
		posts.filter((post) => getPostSlug(post) === slug),
		lang,
	);

export function resolveTranslationsByLang<T extends PostRef>(posts: T[], post: T) {
	const slug = getPostSlug(post);
	return Object.fromEntries(
		SITE_LANGS.map((lang) => [
			lang,
			lang === post.data.lang
				? post
				: posts.find((c) => c.id !== post.id && c.data.lang === lang && getPostSlug(c) === slug),
		]),
	) as Record<SiteLang, T | undefined>;
}
