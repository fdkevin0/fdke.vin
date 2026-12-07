import { DurableObject } from "cloudflare:workers";
import { handle } from "@astrojs/cloudflare/handler";
import type { Message as FedifyMessage } from "@fedify/fedify";
import { AP_DELIVERY_QUEUE_NAME } from "@/lib/ap/config";
import type { AlbumFinalizeMessage } from "@/lib/ap/types";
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
import type { FeedEnv } from "@/lib/feed/runtime";
import type { FeedAiMessage, FeedFetchMessage, FeedRunState } from "@/lib/feed/types";
import { RSS_AI_QUEUE_NAME, RSS_FETCH_QUEUE_NAME } from "@/lib/feed/types";
import { handleLookupHostRequest, LOOKUP_HOST } from "@/lib/network/handler";

const QUEUE_CONCURRENCY = 4;

const AP_EXACT_OR_PREFIX_PATHS = [
	"/.well-known/webfinger",
	"/.well-known/nodeinfo",
	"/nodeinfo",
	"/actor",
	"/users",
	"/inbox",
] as const;

const AP_ACCEPT_MEDIA_TYPES = [
	"application/activity+json",
	"application/ld+json",
	"application/jrd+json",
] as const;

let cachedFederation: ReturnType<typeof import("@/lib/ap/federation").createFederation> | null =
	null;

function getFederation(env: FeedEnv) {
	if (!cachedFederation) {
		cachedFederation = import("@/lib/ap/federation")
			.then(({ createFederation }) => createFederation(env))
			.catch((error) => {
				cachedFederation = null;
				throw error;
			});
	}
	return cachedFederation;
}

/**
 * Decide whether a request belongs to Fedify before importing the ActivityPub
 * bundle. Non-AP traffic goes straight to Astro without loading Fedify.
 */
function shouldRouteToFederation(request: Request, pathname: string): boolean {
	for (const prefix of AP_EXACT_OR_PREFIX_PATHS) {
		if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
			return true;
		}
	}

	if (pathname.startsWith("/notes/")) {
		const accept = request.headers.get("accept")?.toLowerCase() ?? "";
		return AP_ACCEPT_MEDIA_TYPES.some((mediaType) => accept.includes(mediaType));
	}

	return false;
}

async function runWithConcurrency<T>(
	items: readonly T[],
	limit: number,
	worker: (item: T) => Promise<void>,
): Promise<void> {
	let cursor = 0;
	const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (cursor < items.length) {
			const index = cursor++;
			await worker(items[index] as T);
		}
	});
	await Promise.allSettled(runners);
}

export class FeedCoordinator extends DurableObject<FeedEnv> {
	async startRun(options: {
		trigger: FeedRunState["trigger"];
		triggeredByEmail: string | null;
	}): Promise<FeedRunState> {
		return startRun(this.ctx, this.env, options);
	}

	async completeRunFeed(payload: {
		runId: string;
		ok: boolean;
	}): Promise<(FeedRunState & { completed?: boolean }) | null> {
		return completeRunFeed(this.ctx, payload);
	}

	override async alarm(): Promise<void> {
		await recoverTimedOutRun(this.ctx);
	}
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const { hostname, pathname } = new URL(request.url);

		// The lookup host is answered before Astro sees the request: it uses none
		// of the site's pipeline — no auth, no i18n, no page routing — and it is
		// the one endpoint here that scripts poll. See `docs/network.md`.
		if (hostname === LOOKUP_HOST) {
			return handleLookupHostRequest(request, {
				token: env.RADAR_API_TOKEN,
				cache: getEdgeCache(),
				waitUntil: (promise) => ctx.waitUntil(promise),
			});
		}

		if (!shouldRouteToFederation(request, pathname)) {
			return handle(request, env, ctx);
		}

		const federation = await getFederation(env);
		return federation.fetch(request, {
			contextData: env,
			onNotFound: (fallbackRequest) => handle(fallbackRequest, env, ctx),
			onNotAcceptable: (fallbackRequest) => handle(fallbackRequest, env, ctx),
		});
	},
	async scheduled(controller, env, _ctx): Promise<void> {
		// Two crons share this handler; `controller.cron` is the expression that fired.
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
					const body = message.body as FeedAiMessage;
					await processAiMessage(env, body.itemId);
				} else if (batch.queue === AP_DELIVERY_QUEUE_NAME) {
					const body = message.body as FedifyMessage | AlbumFinalizeMessage;
					if ("kind" in body && body.kind === "AlbumFinalize") {
						const { processAlbumFinalizeMessage } = await import("@/lib/ap/ingest");
						await processAlbumFinalizeMessage(env, body as AlbumFinalizeMessage);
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
} satisfies ExportedHandler<FeedEnv>;
