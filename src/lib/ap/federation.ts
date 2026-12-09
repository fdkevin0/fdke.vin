import { WorkersKvStore, WorkersMessageQueue } from "@fedify/cfworkers";
import {
	type Context,
	createFederationBuilder,
	type InboxContext,
	type Message,
} from "@fedify/fedify";
import { importJwk } from "@fedify/fedify/sig";
import * as vocab from "@fedify/fedify/vocab";
import { Temporal as TemporalPolyfill } from "@js-temporal/polyfill";
import { ulid } from "ulid";
import { renderNoteMarkdown, sanitizeRemoteHtml } from "@/lib/ap/content";
import * as store from "@/lib/ap/storage";
import { parseHttpUrl, readBoundedBytes } from "@/lib/api/http";
import { sha256Hex } from "@/lib/crypto";
import { dbAll, dbFirst, dbRun } from "@/lib/db";
import { siteConfig } from "@/site.config";

export type DeliveryKind = "Create" | "Update" | "Delete";
export type AddressingOptions = { origin: URL | string; actorId: URL; followersUri: URL };
export type SerializeNoteOptions = AddressingOptions & {
	htmlContent: string;
	attachments?: store.NoteAttachment[];
};

const OUTBOX_PAGE_SIZE = 20;
const AVATAR_TIMEOUT_MS = 10_000;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const toInstant = (date: Date) =>
	TemporalPolyfill.Instant.from(date.toISOString()) as unknown as Temporal.Instant;
const text = (v: unknown) => (v == null ? null : String(v));

// --- RSA keypair (cached per raw secret so rotation re-imports; failed loads evicted) ---

const keyPairCache = new Map<string, Promise<{ privateKey: CryptoKey; publicKey: CryptoKey }>>();

export function loadActorKeyPair(env: Env) {
	const raw = env.AP_RSA_PRIVATE_KEY;
	if (!raw) return Promise.reject(new Error("AP_RSA_PRIVATE_KEY secret is not configured"));
	const cached = keyPairCache.get(raw);
	if (cached) return cached;

	const promise = (async () => {
		let jwk: JsonWebKey;
		try {
			jwk = JSON.parse(raw) as JsonWebKey;
		} catch {
			throw new Error("AP_RSA_PRIVATE_KEY is not valid JSON (expected an RSA JWK)");
		}
		const { d: _d, p: _p, q: _q, dp: _dp, dq: _dq, qi: _qi, ...pub } = jwk;
		const [privateKey, publicKey] = await Promise.all([
			importJwk(jwk, "private"),
			importJwk({ ...pub, key_ops: ["verify"] }, "public"),
		]);
		return { privateKey, publicKey };
	})().catch((error) => {
		keyPairCache.delete(raw);
		throw error;
	});
	keyPairCache.set(raw, promise);
	return promise;
}

// --- AS2 serialization & activity builders ---

export function buildNoteObject(note: store.Note, opts: SerializeNoteOptions): vocab.Note {
	const base = opts.origin instanceof URL ? opts.origin : new URL(opts.origin);
	const attachments = (opts.attachments ?? []).map(
		(a) =>
			new vocab.Document({
				mediaType: a.mediaType,
				url: new URL(a.url, base),
				...(a.name != null ? { name: a.name } : {}),
			}),
	);
	return new vocab.Note({
		id: new URL(`/notes/${note.id}/`, base),
		attribution: opts.actorId,
		tos: [vocab.PUBLIC_COLLECTION],
		ccs: [opts.followersUri],
		content: opts.htmlContent,
		published: toInstant(note.publishDate),
		updated: toInstant(note.updatedDate),
		source: new vocab.Source({ content: note.content, mediaType: "text/markdown" }),
		...(note.summary ? { summary: note.summary } : {}),
		...(attachments.length > 0 ? { attachments } : {}),
	});
}

export function buildNoteActivity(
	kind: DeliveryKind,
	noteOrId: store.Note | string,
	opts: AddressingOptions & Partial<SerializeNoteOptions>,
): vocab.Activity {
	const noteId = typeof noteOrId === "string" ? noteOrId : noteOrId.id;
	const noteUrl = new URL(`/notes/${noteId}/`, new URL(String(opts.origin)));
	const shared = { actor: opts.actorId, tos: [vocab.PUBLIC_COLLECTION], ccs: [opts.followersUri] };
	if (kind === "Delete") {
		return new vocab.Delete({
			id: new URL("#delete", noteUrl),
			object: new vocab.Tombstone({ id: noteUrl }),
			...shared,
		});
	}
	const note = noteOrId as store.Note;
	const object = buildNoteObject(note, opts as SerializeNoteOptions);
	const ActivityClass = kind === "Create" ? vocab.Create : vocab.Update;
	return new ActivityClass({
		id: new URL(
			kind === "Create" ? "#create" : `#updates/${note.updatedDate.toISOString()}`,
			noteUrl,
		),
		published: toInstant(kind === "Create" ? note.publishDate : note.updatedDate),
		object,
		...shared,
	});
}

const addressing = (ctx: Context<Env>): AddressingOptions => ({
	origin: ctx.origin,
	actorId: ctx.getActorUri(store.AP_USERNAME),
	followersUri: ctx.getFollowersUri(store.AP_USERNAME),
});

async function loadNoteOptions(ctx: Context<Env>, note: store.Note): Promise<SerializeNoteOptions> {
	const [htmlContent, attachments] = await Promise.all([
		renderNoteMarkdown(note.content),
		store.listNoteAttachments(ctx.data, note.id),
	]);
	return { ...addressing(ctx), htmlContent, attachments };
}

// --- Remote avatar proxy (R2 cache, 5MB hard cap) ---

async function proxyRemoteImage(env: Env, sourceUrl?: string | null): Promise<string | null> {
	const safeUrl = sourceUrl ? parseHttpUrl(sourceUrl) : null;
	if (!safeUrl) return null;
	try {
		const key = `avatars/${sha256Hex(sourceUrl as string)}`;
		if (await env.AP_BUCKET.head(key).catch(() => null)) return `${store.MEDIA_PATH}${key}`;

		const res = await fetch(safeUrl, {
			redirect: "follow",
			signal: AbortSignal.timeout(AVATAR_TIMEOUT_MS),
		});
		if (!res.ok) return null;
		const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
		if (!contentType.startsWith("image/") || !res.body) {
			await res.body?.cancel();
			return null;
		}
		const bytes = await readBoundedBytes(res, MAX_AVATAR_BYTES);
		if (!bytes || bytes.byteLength === 0) return null;
		await env.AP_BUCKET.put(key, bytes, { httpMetadata: { contentType } });
		return `${store.MEDIA_PATH}${key}`;
	} catch {
		return null;
	}
}

// --- Fedify builder & dispatchers ---

const builder = createFederationBuilder<Env>();
const isMe = (id: string) => id === store.AP_USERNAME;

builder
	.setActorDispatcher("/users/{identifier}", async (ctx, id) => {
		if (!isMe(id)) return null;
		const [keys, actor] = [await ctx.getActorKeyPairs(id), ctx.getActorUri(id)];
		return new vocab.Application({
			id: actor,
			preferredUsername: store.AP_USERNAME,
			name: siteConfig.author,
			summary: siteConfig.description,
			url: new URL(siteConfig.url),
			manuallyApprovesFollowers: false,
			discoverable: true,
			indexable: true,
			inbox: ctx.getInboxUri(id),
			outbox: ctx.getOutboxUri(id),
			followers: ctx.getFollowersUri(id),
			icon: new vocab.Image({ url: new URL("/icons/icon-512.png", actor), mediaType: "image/png" }),
			image: new vocab.Image({ url: new URL("/social-card.png", actor), mediaType: "image/png" }),
			endpoints: new vocab.Endpoints({ sharedInbox: ctx.getInboxUri() }),
			assertionMethods: keys.map((k) => k.multikey),
			...(keys[0] ? { publicKey: keys[0].cryptographicKey } : {}),
		});
	})
	.mapActorAlias("/actor", store.AP_USERNAME)
	.setKeyPairsDispatcher(async (ctx, id) => (isMe(id) ? [await loadActorKeyPair(ctx.data)] : []));

builder.setObjectDispatcher(vocab.Note, "/notes/{id}/", async (ctx, { id }) => {
	const note = await store.getNoteById(ctx.data, id);
	return note ? buildNoteObject(note, await loadNoteOptions(ctx, note)) : null;
});

builder
	.setOutboxDispatcher("/users/{identifier}/outbox", async (ctx, id, cursor) => {
		if (!isMe(id) || (cursor !== null && !/^\d+$/.test(cursor))) return null;
		const offset = cursor === null ? 0 : Number.parseInt(cursor, 10);
		const rows = await store.listNotes(ctx.data, { limit: OUTBOX_PAGE_SIZE + 1, offset });
		return {
			items: await Promise.all(
				rows
					.slice(0, OUTBOX_PAGE_SIZE)
					.map(async (note) => buildNoteActivity("Create", note, await loadNoteOptions(ctx, note))),
			),
			nextCursor: rows.length > OUTBOX_PAGE_SIZE ? String(offset + OUTBOX_PAGE_SIZE) : null,
			prevCursor: offset > 0 ? String(Math.max(0, offset - OUTBOX_PAGE_SIZE)) : null,
		};
	})
	.setCounter((ctx, id) => (isMe(id) ? store.countNotes(ctx.data) : null))
	.setFirstCursor((_ctx, id) => (isMe(id) ? "0" : null));

builder
	.setFollowersDispatcher("/users/{identifier}/followers", async (ctx, id) => {
		if (!isMe(id)) return null;
		const rows = await dbAll<{ actorId: string; inboxUrl: string; sharedInboxUrl: string | null }>(
			ctx.data.DATABASE,
			"SELECT actor_id AS actorId, inbox_url AS inboxUrl, shared_inbox_url AS sharedInboxUrl FROM ap_followers",
		);
		return {
			items: rows.map((row) => ({
				id: new URL(row.actorId),
				inboxId: new URL(row.inboxUrl),
				endpoints: { sharedInbox: row.sharedInboxUrl ? new URL(row.sharedInboxUrl) : null },
			})),
		};
	})
	.setCounter((ctx, id) => (isMe(id) ? store.countFollowers(ctx.data) : null));

// --- Inbox handlers ---

async function unblockedActorId(
	ctx: InboxContext<Env>,
	activity: vocab.Activity,
): Promise<URL | null> {
	const domain = activity.actorId ? store.domainOf(activity.actorId.href) : null;
	if (!activity.actorId || !domain) return null;
	const blocked = await dbFirst(
		ctx.data.DATABASE,
		"SELECT 1 FROM ap_blocklist WHERE domain = ?1",
		domain,
	);
	return blocked ? null : activity.actorId;
}

async function resolveLocalNoteId(ctx: InboxContext<Env>, uri: URL | null): Promise<string | null> {
	if (!uri || uri.hostname !== ctx.hostname) return null;
	const id = uri.pathname.match(/^\/notes\/([^/]+)\/?$/)?.[1] ?? null;
	return id && (await store.getNoteById(ctx.data, id)) ? id : null;
}

async function saveInteraction(
	ctx: InboxContext<Env>,
	actor: vocab.Actor,
	input: {
		activityId: URL | null;
		noteId: string;
		kind: store.InteractionKind;
		objectId: URL;
		content?: string | null;
		url?: URL;
		publishedAt?: string | null;
	},
) {
	const username = text(actor.preferredUsername)?.trim() || null;
	const icon = await actor.getIcon(ctx);
	const iconUrl = icon?.url instanceof URL ? icon.url : (icon?.url?.href ?? icon?.id);
	await dbRun(
		ctx.data.DATABASE,
		`INSERT INTO ap_interactions (id, activity_id, note_id, kind, actor_id, actor_name, actor_handle, actor_avatar_url, object_id, content, url, published_at, created_at, hidden)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 0)
		 ON CONFLICT(note_id, actor_id, kind, object_id) DO NOTHING`,
		ulid(),
		input.activityId?.href ?? null,
		input.noteId,
		input.kind,
		actor.id?.href ?? "",
		text(actor.name)?.trim() || username,
		username && actor.id ? `@${username}@${actor.id.host}` : null,
		await proxyRemoteImage(ctx.data, iconUrl?.href),
		input.objectId.href,
		input.content ?? null,
		(input.url ?? input.objectId).href,
		input.publishedAt ?? null,
		new Date().toISOString(),
	);
}

async function handleReaction(
	ctx: InboxContext<Env>,
	act: vocab.Like | vocab.Announce,
	kind: "like" | "announce",
) {
	if (!(await unblockedActorId(ctx, act)) || !act.objectId) return;
	const [actor, noteId] = await Promise.all([
		act.getActor(ctx),
		resolveLocalNoteId(ctx, act.objectId),
	]);
	if (actor?.id && noteId) {
		await saveInteraction(ctx, actor, { activityId: act.id, noteId, kind, objectId: act.objectId });
	}
}

builder
	.setInboxListeners("/users/{identifier}/inbox", "/inbox")
	.on(vocab.Follow, async (ctx, follow) => {
		const selfUri = ctx.getActorUri(store.AP_USERNAME);
		if (follow.objectId?.href !== selfUri.href || !(await unblockedActorId(ctx, follow))) return;
		const actor = await follow.getActor(ctx);
		if (!actor?.id || !actor.inboxId) return;
		await dbRun(
			ctx.data.DATABASE,
			`INSERT INTO ap_followers (actor_id, inbox_url, shared_inbox_url, created_at) VALUES (?1, ?2, ?3, ?4)
			 ON CONFLICT(actor_id) DO UPDATE SET inbox_url = excluded.inbox_url, shared_inbox_url = excluded.shared_inbox_url`,
			actor.id.href,
			actor.inboxId.href,
			actor.endpoints?.sharedInbox?.href ?? null,
			new Date().toISOString(),
		);
		await ctx.sendActivity(
			{ identifier: store.AP_USERNAME },
			actor,
			new vocab.Accept({
				id: new URL(`#accepts/${ulid()}`, selfUri),
				actor: selfUri,
				object: follow,
			}),
		);
	})
	.on(vocab.Undo, async (ctx, undo) => {
		const actorId = await unblockedActorId(ctx, undo);
		if (!actorId) return;
		const obj = await undo.getObject(ctx);
		if (obj instanceof vocab.Follow) {
			await dbRun(ctx.data.DATABASE, "DELETE FROM ap_followers WHERE actor_id = ?1", actorId.href);
		} else if (obj instanceof vocab.Like || obj instanceof vocab.Announce) {
			await dbRun(
				ctx.data.DATABASE,
				`DELETE FROM ap_interactions
				 WHERE (?1 IS NOT NULL AND activity_id = ?1)
				    OR (?4 IS NOT NULL AND actor_id = ?2 AND kind = ?3 AND object_id = ?4)`,
				obj.id?.href ?? null,
				actorId.href,
				obj instanceof vocab.Like ? "like" : "announce",
				obj.objectId?.href ?? null,
			);
		}
	})
	.on(vocab.Create, async (ctx, create) => {
		if (!(await unblockedActorId(ctx, create))) return;
		const [actor, obj] = await Promise.all([create.getActor(ctx), create.getObject(ctx)]);
		if (!actor?.id || !(obj instanceof vocab.Note) || !obj.id) return;
		const noteId = await resolveLocalNoteId(ctx, obj.replyTargetId);
		if (!noteId) return;
		await saveInteraction(ctx, actor, {
			activityId: create.id,
			noteId,
			kind: "reply",
			objectId: obj.id,
			content: await sanitizeRemoteHtml(text(obj.content) ?? ""),
			url: obj.url instanceof URL ? obj.url : obj.id,
			publishedAt: obj.published?.toString() ?? null,
		});
	})
	.on(vocab.Like, (ctx, act) => handleReaction(ctx, act, "like"))
	.on(vocab.Announce, (ctx, act) => handleReaction(ctx, act, "announce"))
	.on(vocab.Delete, async (ctx, act) => {
		if ((await unblockedActorId(ctx, act)) && act.objectId) {
			await dbRun(
				ctx.data.DATABASE,
				"DELETE FROM ap_interactions WHERE object_id = ?1",
				act.objectId.href,
			);
		}
	});

// --- Public entrypoints ---

export function createFederation(env: Env) {
	return builder.build({
		kv: new WorkersKvStore(env.AP_FEDIFY_KV),
		queue: new WorkersMessageQueue(env.AP_DELIVERY_QUEUE),
		origin: siteConfig.url,
	});
}

export async function sendNoteActivity(
	env: Env,
	kind: DeliveryKind,
	noteId: string,
): Promise<void> {
	const ctx = (await createFederation(env)).createContext(new URL(siteConfig.url), env);
	const note = kind === "Delete" ? null : await store.getNoteById(env, noteId);
	if (kind !== "Delete" && !note) return;
	const activity =
		kind === "Delete"
			? buildNoteActivity("Delete", noteId, addressing(ctx))
			: buildNoteActivity(kind, note as store.Note, await loadNoteOptions(ctx, note as store.Note));
	await ctx.sendActivity({ identifier: store.AP_USERNAME }, "followers", activity, {
		preferSharedInbox: true,
	});
}

export async function processFederationMessage(env: Env, message: Message): Promise<void> {
	const result = await new WorkersMessageQueue(env.AP_DELIVERY_QUEUE).processMessage(message);
	if (!result.shouldProcess) throw new Error("Fedify ordering lock is busy");
	try {
		await (await createFederation(env)).processQueuedTask(env, result.message as Message);
	} finally {
		await result.release?.();
	}
}
