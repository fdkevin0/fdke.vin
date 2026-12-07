import { fileURLToPath } from "node:url";
import cloudflare from "@astrojs/cloudflare";
// Rehype plugins
import { rehypeHeadingIds, unified } from "@astrojs/markdown-remark";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import tailwind from "@tailwindcss/vite";
import { defineConfig, envField } from "astro/config";
import robotsTxt from "astro-robots-txt";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeExternalLinks from "rehype-external-links";
import rehypeUnwrapImages from "rehype-unwrap-images";
// Remark plugins
import { remarkReadingTime } from "./src/plugins/remark-reading-time";
import { siteConfig } from "./src/site.config";

// https://astro.build/config
export default defineConfig({
	site: siteConfig.url,
	session: false,

	integrations: [sitemap(), mdx(), robotsTxt()],

	markdown: {
		processor: unified({
			rehypePlugins: [
				rehypeHeadingIds,
				[rehypeAutolinkHeadings, { behavior: "wrap", properties: { className: ["not-prose"] } }],
				[
					rehypeExternalLinks,
					{
						rel: ["noreferrer", "noopener"],
						target: "_blank",
					},
				],
				rehypeUnwrapImages,
			],
			remarkPlugins: [remarkReadingTime],
			remarkRehype: {
				footnoteLabelProperties: {
					className: [""],
				},
			},
		}),
	},

	vite: {
		optimizeDeps: {
			exclude: ["@resvg/resvg-wasm"],
		},
		resolve: {
			alias: {
				debug: fileURLToPath(new URL("./src/shims/debug.ts", import.meta.url)),
			},
		},
		ssr: {
			noExternal: ["debug"],
		},
		// biome-ignore lint/suspicious/noExplicitAny: Astro and Tailwind resolve incompatible Vite plugin types here.
		plugins: [tailwind()] as any,
	},

	env: {
		schema: {
			WEBMENTION_URL: envField.string({ context: "client", access: "public", optional: true }),
			WEBMENTION_PINGBACK: envField.string({ context: "client", access: "public", optional: true }),
			CLOUDFLARE_TEAM_DOMAIN: envField.string({
				context: "server",
				access: "public",
				optional: true,
			}),
			CLOUDFLARE_POLICY_AUD: envField.string({
				context: "server",
				access: "public",
				optional: true,
			}),
		},
	},

	adapter: cloudflare({
		inspectorPort: 0,
		remoteBindings: !process.env.CI,
		imageService: { build: "compile", runtime: "cloudflare-binding" },
		prerenderEnvironment: "node",
	}),
});
