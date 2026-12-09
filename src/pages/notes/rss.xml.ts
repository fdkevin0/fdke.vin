import { env } from "cloudflare:workers";
import rss from "@astrojs/rss";
import { listNotes } from "@/lib/ap/storage";
import { siteConfig } from "@/site.config";

export const prerender = false;

export const GET = async () =>
	rss({
		title: siteConfig.title,
		description: siteConfig.description,
		site: import.meta.env.SITE,
		items: (await listNotes(env)).map((note) => ({
			title: note.title ?? `Note on ${note.publishDate.toLocaleDateString()}`,
			pubDate: note.publishDate,
			link: `notes/${note.id}/`,
		})),
	});
