import { DurableObject } from "cloudflare:workers";
import { handle } from "@astrojs/cloudflare/handler";
import type { Message as FedifyMessage } from "@fedify/fedify";
import { type AlbumFinalizeMessage, AP_DELIVERY_QUEUE_NAME, AP_USERNAME } from "@/lib/ap/storage";
import { BOC_POLL_CRON, pollBocRates } from "@/lib/api/exchange/poll";
import { getErrorMessage } from "@/lib/api/http";
import { getEdgeCache } from "@/lib/cloudflare-runtime";
import { processAiMessage } from "@/lib/feed/ai";
import {
	completeRunFeed,
	recoverTimedOutRun,
	startRun,
	triggerFeedRun,
} from "@/lib/feed/coordinator";
import { processFeedFetchMessage } from "@/lib/feed/ingest";
import {
	type FeedAiMessage,
	type FeedFetchMessage,
	type FeedRunState,
	RSS_AI_QUEUE_NAME,
	RSS_FETCH_QUEUE_NAME,
} from "@/lib/feed/types";
import { handleLookupHostRequest, LOOKUP_HOST } from "@/lib/network/handler";

const QUEUE_CONCURRENCY = 4;
const AP_PREFIXES = [
	"/.well-known/webfinger",
	"/.well-known/nodeinfo",
	"/nodeinfo",
	"/actor",
	"/users",
	"/inbox",
] as const;
const AP_ACCEPT = [
	"application/activity+json",
	"application/ld+json",
	"application/jrd+json",
] as const;

let cachedFederation: ReturnType<typeof import("@/lib/ap/federation").createFederation> | null =
	null;

function getFederation(env: Env) {
	cachedFederation ??= import("@/lib/ap/federation")
		.then(({ createFederation }) => createFederation(env))
		.catch((error) => {
			cachedFederation = null;
			throw error;
		});
	return cachedFederation;
}

/** Route only ActivityPub traffic to Fedify so regular pages never load the AP bundle. */
function shouldRouteToFederation(request: Request, pathname: string): boolean {
	if (AP_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return true;
	if (!pathname.startsWith("/notes/")) return false;
	const accept = request.headers.get("accept")?.toLowerCase() ?? "";
	return AP_ACCEPT.some((type) => accept.includes(type));
}

async function runWithConcurrency<T>(
	items: readonly T[],
	limit: number,
	worker: (item: T) => Promise<void>,
): Promise<void> {
	let cursor = 0;
	await Promise.allSettled(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (cursor < items.length) await worker(items[cursor++] as T);
		}),
	);
}

export class FeedCoordinator extends DurableObject<Env> {
	startRun(options: { trigger: FeedRunState["trigger"]; triggeredByEmail: string | null }) {
		return startRun(this.ctx, this.env, options);
	}
	completeRunFeed(payload: { runId: string; ok: boolean }) {
		return completeRunFeed(this.ctx, payload);
	}
	override alarm() {
		return recoverTimedOutRun(this.ctx);
	}
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const { hostname, pathname } = new URL(request.url);

		// Short-circuit the lookup host before Astro (no auth, i18n, or page routing). See `docs/network.md`.
		if (hostname === LOOKUP_HOST) {
			return handleLookupHostRequest(request, {
				token: env.RADAR_API_TOKEN,
				cache: getEdgeCache(),
				waitUntil: (promise) => ctx.waitUntil(promise),
			});
		}

		if (pathname === "/followers" || pathname === "/outbox") {
			return Response.redirect(new URL(`/users/${AP_USERNAME}${pathname}`, request.url), 308);
		}

		const fallback = (req: Request) => handle(req, env, ctx);
		if (!shouldRouteToFederation(request, pathname)) return fallback(request);

		return (await getFederation(env)).fetch(request, {
			contextData: env,
			onNotFound: fallback,
			onNotAcceptable: fallback,
		});
	},
	async scheduled(controller, env, _ctx): Promise<void> {
		if (controller.cron === BOC_POLL_CRON) {
			const result = await pollBocRates(env);
			console.log(
				result.alreadyStored
					? `[cron:boc] fetched ${result.fetched} rates, already stored`
					: `[cron:boc] fetched ${result.fetched} rates, inserted ${result.inserted}`,
			);
			return;
		}
		await triggerFeedRun(env, "cron", null);
	},
	async queue(batch, env, _ctx): Promise<void> {
		await runWithConcurrency(batch.messages, QUEUE_CONCURRENCY, async (message) => {
			try {
				if (batch.queue === RSS_FETCH_QUEUE_NAME) {
					await processFeedFetchMessage(env, message.body as FeedFetchMessage);
				} else if (batch.queue === RSS_AI_QUEUE_NAME) {
					await processAiMessage(env, (message.body as FeedAiMessage).itemId);
				} else if (batch.queue === AP_DELIVERY_QUEUE_NAME) {
					const body = message.body as FedifyMessage | AlbumFinalizeMessage;
					if ("kind" in body && body.kind === "AlbumFinalize") {
						const { processAlbumFinalizeMessage } = await import("@/lib/ap/telegram");
						await processAlbumFinalizeMessage(env, body);
					} else {
						const { processFederationMessage } = await import("@/lib/ap/federation");
						await processFederationMessage(env, body as FedifyMessage);
					}
				}
				message.ack();
			} catch (error) {
				console.error(
					`[queue:${batch.queue}] message failed`,
					getErrorMessage(error, "Unknown queue error"),
				);
				message.retry({ delaySeconds: Math.min(message.attempts * 30, 300) });
			}
		});
	},
} satisfies ExportedHandler<Env>;
