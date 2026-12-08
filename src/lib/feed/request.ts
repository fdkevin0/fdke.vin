import { z } from "zod";
import { parseHttpUrl, readJson } from "@/lib/api/http";

function httpUrlSchema(message: string) {
	return z
		.string(message)
		.trim()
		.min(1, message)
		.transform((value, ctx) => {
			const normalized = parseHttpUrl(value);
			if (normalized) return normalized;
			ctx.addIssue({ code: "custom", message });
			return z.NEVER;
		});
}

const flagsSchema = {
	isActive: z.boolean().optional().default(true),
	aiTranslationEnabled: z.boolean().optional().default(true),
};

export const createFeedSourceSchema = z.object({
	feedUrl: httpUrlSchema("A valid feedUrl is required"),
	...flagsSchema,
});

export const feedSourceSchema = z.object({
	title: z.string("Feed title is required").trim().min(1, "Feed title is required"),
	feedUrl: httpUrlSchema("A valid feedUrl is required"),
	siteUrl: z
		.union([httpUrlSchema("siteUrl must be a valid http or https URL"), z.literal(""), z.null()])
		.optional()
		.transform((value) => value || null),
	...flagsSchema,
});

export type FeedSourceCreateInput = z.output<typeof createFeedSourceSchema>;
export type FeedSourceInput = z.output<typeof feedSourceSchema>;

export function readCreateFeedSourceInput(
	request: Request,
): Promise<FeedSourceCreateInput | Response> {
	return readJson(request, createFeedSourceSchema);
}

export function readFeedSourceInput(request: Request): Promise<FeedSourceInput | Response> {
	return readJson(request, feedSourceSchema);
}
