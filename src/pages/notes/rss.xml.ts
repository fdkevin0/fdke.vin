import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";
import { buildNotesFeed } from "@/lib/rss";

export const prerender = false;

export const GET = async () => buildNotesFeed(await requireCloudflareEnv("DATABASE"));
