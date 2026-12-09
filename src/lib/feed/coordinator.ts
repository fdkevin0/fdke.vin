import { DurableObject } from "cloudflare:workers";
import { listFeedSources, sendQueueBatches } from "@/lib/feed/storage";
import { FEED_COORDINATOR_NAME, type FeedRunState } from "@/lib/feed/types";

const RUN_STATE_KEY = "feed-run-state";
const RUN_TIMEOUT_MS = 1000 * 60 * 30;

export const getFeedCoordinator = (env: Pick<Env, "FEED_COORDINATOR">) =>
	env.FEED_COORDINATOR.get(env.FEED_COORDINATOR.idFromName(FEED_COORDINATOR_NAME));

export const triggerFeedRun = (
	env: Pick<Env, "FEED_COORDINATOR">,
	trigger: FeedRunState["trigger"],
	triggeredByEmail: string | null,
): Promise<FeedRunState> => getFeedCoordinator(env).startRun({ trigger, triggeredByEmail });

export class FeedCoordinator extends DurableObject<Env> {
	async startRun(options: {
		trigger: FeedRunState["trigger"];
		triggeredByEmail: string | null;
	}): Promise<FeedRunState> {
		const existing = await this.ctx.storage.get<FeedRunState>(RUN_STATE_KEY);
		if (existing && existing.pending > 0) return existing;

		const feeds = await listFeedSources(this.env, { activeOnly: true });
		const runId = crypto.randomUUID();
		const nextState: FeedRunState = {
			runId,
			total: feeds.length,
			pending: feeds.length,
			successCount: 0,
			failureCount: 0,
			trigger: options.trigger,
			startedAt: new Date().toISOString(),
			triggeredByEmail: options.triggeredByEmail,
		};

		if (feeds.length === 0) {
			await this.ctx.storage.delete(RUN_STATE_KEY);
			return nextState;
		}

		await this.ctx.storage.put(RUN_STATE_KEY, nextState);
		await this.ctx.storage.setAlarm(Date.now() + RUN_TIMEOUT_MS);
		await sendQueueBatches(
			this.env.RSS_FETCH_QUEUE,
			feeds.map(({ id: feedId, feedUrl, aiTranslationEnabled }) => ({
				runId,
				feedId,
				feedUrl,
				aiTranslationEnabled,
			})),
		);
		return nextState;
	}

	async completeRunFeed(payload: {
		runId: string;
		ok: boolean;
	}): Promise<(FeedRunState & { completed?: boolean }) | null> {
		const runState = await this.ctx.storage.get<FeedRunState>(RUN_STATE_KEY);
		if (!runState || runState.runId !== payload.runId) return null;

		runState.pending = Math.max(0, runState.pending - 1);
		if (payload.ok) runState.successCount += 1;
		else runState.failureCount += 1;

		if (runState.pending === 0) {
			await this.ctx.storage.delete(RUN_STATE_KEY);
			await this.ctx.storage.deleteAlarm();
			return { ...runState, completed: true };
		}
		await this.ctx.storage.put(RUN_STATE_KEY, runState);
		return runState;
	}

	override async alarm(): Promise<void> {
		if (!(await this.ctx.storage.get<FeedRunState>(RUN_STATE_KEY))) return;
		await this.ctx.storage.delete(RUN_STATE_KEY);
		await this.ctx.storage.deleteAlarm();
	}
}
