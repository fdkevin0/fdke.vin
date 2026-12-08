import rss from "@astrojs/rss";
import { getPostsByLang } from "@/data/post";
import { listNotes } from "@/lib/ap/storage";
import type { SiteLang } from "@/lib/i18n";
import { getPostPath } from "@/lib/post";
import { siteConfig } from "@/site.config";

export async function buildBlogFeed(lang: SiteLang, explicit: boolean) {
	const posts = await getPostsByLang(lang);
	return rss({
		title: `${siteConfig.title} (${lang})`,
		description: siteConfig.description,
		site: import.meta.env.SITE,
		items: posts.map((post) => ({
			title: post.data.title,
			description: post.data.description,
			pubDate: post.data.publishDate,
			link: getPostPath(post, explicit),
		})),
	});
}

export async function buildNotesFeed(env: Env) {
	const notes = await listNotes(env);
	return rss({
		title: siteConfig.title,
		description: siteConfig.description,
		site: import.meta.env.SITE,
		items: notes.map((note) => ({
			title: note.title ?? `Note on ${note.publishDate.toLocaleDateString()}`,
			pubDate: note.publishDate,
			link: `notes/${note.id}/`,
		})),
	});
}
