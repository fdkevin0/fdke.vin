import { z } from "zod";
import { parseHttpUrl } from "@/lib/api/http";

const httpUrl = (message: string) =>
	z
		.string(message)
		.trim()
		.min(1, message)
		.transform((value, ctx) => {
			const normalized = parseHttpUrl(value);
			if (normalized) return normalized;
			ctx.addIssue({ code: "custom", message });
			return z.NEVER;
		});

export const createFeedSourceSchema = z.object({
	feedUrl: httpUrl("A valid feedUrl is required"),
	isActive: z.boolean().optional().default(true),
	aiTranslationEnabled: z.boolean().optional().default(true),
});

export const feedSourceSchema = createFeedSourceSchema.extend({
	title: z.string("Feed title is required").trim().min(1, "Feed title is required"),
	siteUrl: z
		.union([httpUrl("siteUrl must be a valid http or https URL"), z.literal(""), z.null()])
		.optional()
		.transform((value) => value || null),
});

export type FeedSourceCreateInput = z.output<typeof createFeedSourceSchema>;
export type FeedSourceInput = z.output<typeof feedSourceSchema>;
