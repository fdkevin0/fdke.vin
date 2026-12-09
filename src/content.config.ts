import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "zod";
import { SITE_LANGS } from "@/lib/i18n";

const post = defineCollection({
	loader: glob({ base: "./src/content/post", pattern: "**/*.{md,mdx}" }),
	schema: ({ image }) =>
		z.object({
			title: z.string().max(60),
			description: z.string(),
			coverImage: z.object({ alt: z.string(), src: image() }).optional(),
			draft: z.boolean().default(false),
			lang: z.enum(SITE_LANGS).default("zh"),
			ogImage: z.string().optional(),
			tags: z
				.array(z.string())
				.default([])
				.transform((tags) => [...new Set(tags.map((tag) => tag.toLowerCase()))]),
			publishDate: z.coerce.date(),
			updatedDate: z.coerce.date().optional(),
			pinned: z.boolean().default(false),
		}),
});

const tag = defineCollection({
	loader: glob({ base: "./src/content/tag", pattern: "**/*.{md,mdx}" }),
	schema: z.object({
		title: z.string().max(60).optional(),
		description: z.string().optional(),
	}),
});

export const collections = { post, tag };
