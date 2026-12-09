import rss from "@astrojs/rss";
import { getPostsByLang } from "@/data/post";
import { hasExplicitSiteLang } from "@/lib/i18n";
import { getPostPath } from "@/lib/post";
import { siteConfig } from "@/site.config";

export const prerender = false;

export const GET = async ({ url, locals }: { url: URL; locals: App.Locals }) => {
	const lang = locals.siteDefaultLang;
	const explicit = hasExplicitSiteLang(url);
	return rss({
		title: `${siteConfig.title} (${lang})`,
		description: siteConfig.description,
		site: import.meta.env.SITE,
		items: (await getPostsByLang(lang)).map((post) => ({
			title: post.data.title,
			description: post.data.description,
			pubDate: post.data.publishDate,
			link: getPostPath(post, explicit),
		})),
	});
};
