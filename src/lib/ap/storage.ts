import type { Recipient } from "@fedify/fedify/vocab";

export const AP_USERNAME = "fdkevin";
export const AP_DELIVERY_QUEUE_NAME = "ap-delivery-queue";
export const MEDIA_PATH = "/api/ap/media/";

export type NoteSource = "migration" | "telegram" | "dashboard";
export type InteractionKind = "reply" | "like" | "announce";

export interface Note {
	id: string;
	title: string | null;
	content: string;
	summary: string | null;
	publishDate: Date;
	updatedDate: Date;
	source: NoteSource;
}

export interface NoteAttachment {
	id: string;
	url: string;
	mediaType: string;
	name: string | null;
	width: number | null;
	height: number | null;
}

export interface AlbumFinalizeMessage {
	kind: "AlbumFinalize";
	chatId: number;
	groupId: string;
}

export interface Interaction {
	id: string;
	noteId: string;
	kind: InteractionKind;
	actorId: string;
	actorName: string | null;
	actorHandle: string | null;
	actorAvatarUrl: string | null;
	objectId: string | null;
	content: string | null;
	url: string | null;
	publishedAt: string | null;
	createdAt: string;
	hidden: boolean;
}

export interface InteractionCounts {
	replies: number;
	likes: number;
	announces: number;
}

export interface BlockedDomain {
	domain: string;
	reason: string | null;
	createdAt: string;
}

export interface PendingAlbumPhoto {
	id: string;
	groupId: string;
	chatId: number;
	messageId: number;
	fileId: string;
	fileUniqueId: string;
	mediaType: string;
	width: number;
	height: number;
	content: string;
	publishDate: Date;
	arrivedAt: Date;
}

export interface InsertNoteInput {
	id: string;
	content: string;
	publishedAt: string;
	updatedAt?: string;
	title?: string | null;
	summary?: string | null;
	source?: NoteSource;
	telegramChatId?: number | null;
	telegramMessageId?: number | null;
	telegramMediaGroupId?: string | null;
}

export type InsertAttachmentInput = NoteAttachment & { r2Key: string };
export type InsertInteractionInput = Omit<Interaction, "createdAt" | "hidden"> & {
	activityId: string | null;
};

// --- D1 query helpers ---

const nowIso = () => new Date().toISOString();
const changed = (res: D1Result) => (res.meta?.changes ?? 0) > 0;
const run = (env: Env, sql: string, args: unknown[] = []) =>
	env.DATABASE.prepare(sql)
		.bind(...args)
		.run();
const first = <T>(env: Env, sql: string, args: unknown[] = []) =>
	env.DATABASE.prepare(sql)
		.bind(...args)
		.first<T>();
const all = async <T>(env: Env, sql: string, args: unknown[] = []): Promise<T[]> =>
	(
		await env.DATABASE.prepare(sql)
			.bind(...args)
			.all<T>()
	).results ?? [];
const countTable = async (env: Env, table: "ap_notes" | "ap_followers") =>
	(await first<{ total: number }>(env, `SELECT COUNT(*) AS total FROM ${table}`))?.total ?? 0;

// --- Notes & attachments ---

const NOTE_SELECT =
	"id, title, content, summary, published_at AS publishedAt, updated_at AS updatedAt, source";
const ATTACHMENT_COLS =
	"id, note_id, r2_key, url, media_type, name, width, height, position, telegram_message_id";

type RawNote = Omit<Note, "publishDate" | "updatedDate"> & {
	publishedAt: string;
	updatedAt: string;
};
const toNote = ({ publishedAt, updatedAt, ...rest }: RawNote): Note => ({
	...rest,
	publishDate: new Date(publishedAt),
	updatedDate: new Date(updatedAt),
});

export async function getNoteById(env: Env, id: string): Promise<Note | null> {
	const row = await first<RawNote>(env, `SELECT ${NOTE_SELECT} FROM ap_notes WHERE id = ?1`, [id]);
	return row ? toNote(row) : null;
}

export async function listNotes(
	env: Env,
	opts?: { limit?: number; offset?: number },
): Promise<Note[]> {
	const paged = opts?.limit != null;
	const rows = await all<RawNote>(
		env,
		`SELECT ${NOTE_SELECT} FROM ap_notes ORDER BY published_at DESC, id DESC${paged ? " LIMIT ?1 OFFSET ?2" : ""}`,
		paged ? [opts.limit, opts.offset ?? 0] : [],
	);
	return rows.map(toNote);
}

export const countNotes = (env: Env) => countTable(env, "ap_notes");

export async function insertNote(env: Env, n: InsertNoteInput): Promise<void> {
	await run(
		env,
		`INSERT INTO ap_notes (id, title, content, summary, published_at, updated_at, created_at, source, telegram_chat_id, telegram_message_id, telegram_media_group_id)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
		[
			n.id,
			n.title ?? null,
			n.content,
			n.summary ?? null,
			n.publishedAt,
			n.updatedAt ?? n.publishedAt,
			nowIso(),
			n.source ?? "telegram",
			n.telegramChatId ?? null,
			n.telegramMessageId ?? null,
			n.telegramMediaGroupId ?? null,
		],
	);
}

export async function updateNoteContent(
	env: Env,
	id: string,
	content: string,
	updatedAt: string,
): Promise<void> {
	await run(
		env,
		"UPDATE ap_notes SET content = ?2, summary = NULL, updated_at = ?3 WHERE id = ?1",
		[id, content, updatedAt],
	);
}

export async function findNoteIdByTelegram(
	env: Env,
	chatId: number,
	target: { messageId: number } | { mediaGroupId: string },
): Promise<string | null> {
	const [col, val] =
		"messageId" in target
			? ["telegram_message_id", target.messageId]
			: ["telegram_media_group_id", target.mediaGroupId];
	const row = await first<{ id: string }>(
		env,
		`SELECT id FROM ap_notes WHERE telegram_chat_id = ?1 AND ${col} = ?2`,
		[chatId, val],
	);
	return row?.id ?? null;
}

export const deleteNote = async (env: Env, id: string) =>
	changed(await run(env, "DELETE FROM ap_notes WHERE id = ?1", [id]));

export async function replaceNoteAttachments(
	env: Env,
	noteId: string,
	attachments: InsertAttachmentInput[],
): Promise<void> {
	await env.DATABASE.batch([
		env.DATABASE.prepare("DELETE FROM ap_note_attachments WHERE note_id = ?1").bind(noteId),
		...attachments.map((a, pos) =>
			env.DATABASE.prepare(
				`INSERT INTO ap_note_attachments (${ATTACHMENT_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)`,
			).bind(a.id, noteId, a.r2Key, a.url, a.mediaType, a.name, a.width, a.height, pos),
		),
	]);
}

/** Upsert one Album attachment by authoring message id: appends stragglers, replaces edits in place. */
export async function upsertNoteAttachmentByMessage(
	env: Env,
	noteId: string,
	telegramMessageId: number,
	a: InsertAttachmentInput,
): Promise<void> {
	await run(
		env,
		`INSERT INTO ap_note_attachments (${ATTACHMENT_COLS})
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, (SELECT COALESCE(MAX(position) + 1, 0) FROM ap_note_attachments WHERE note_id = ?2), ?9)
		 ON CONFLICT(note_id, telegram_message_id) WHERE telegram_message_id IS NOT NULL DO UPDATE SET
		   r2_key = excluded.r2_key, url = excluded.url, media_type = excluded.media_type,
		   name = excluded.name, width = excluded.width, height = excluded.height`,
		[a.id, noteId, a.r2Key, a.url, a.mediaType, a.name, a.width, a.height, telegramMessageId],
	);
}

export const listNoteAttachments = (env: Env, noteId: string) =>
	all<NoteAttachment>(
		env,
		"SELECT id, url, media_type AS mediaType, name, width, height FROM ap_note_attachments WHERE note_id = ?1 ORDER BY position ASC",
		[noteId],
	);

// --- Blocklist ---

export function domainOf(actorId: string): string | null {
	for (const candidate of [actorId, `https://${actorId}`]) {
		try {
			const host = new URL(candidate).host.toLowerCase();
			if (host) return host;
		} catch {}
	}
	return null;
}

export async function isDomainBlocked(env: Env, actorId: string): Promise<boolean> {
	const domain = domainOf(actorId);
	return (
		domain != null &&
		(await first(env, "SELECT 1 FROM ap_blocklist WHERE domain = ?1", [domain])) != null
	);
}

export const listBlockedDomains = (env: Env) =>
	all<BlockedDomain>(
		env,
		"SELECT domain, reason, created_at AS createdAt FROM ap_blocklist ORDER BY created_at DESC",
	);

export async function addBlockedDomain(
	env: Env,
	input: { domain: string; reason?: string | null },
): Promise<string | null> {
	const domain = domainOf(input.domain);
	if (!domain) return null;
	await run(
		env,
		"INSERT INTO ap_blocklist (domain, reason, created_at) VALUES (?1, ?2, ?3) ON CONFLICT(domain) DO UPDATE SET reason = excluded.reason",
		[domain, input.reason ?? null, nowIso()],
	);
	return domain;
}

export const removeBlockedDomain = async (env: Env, domain: string) => {
	await run(env, "DELETE FROM ap_blocklist WHERE domain = ?1", [
		domainOf(domain) ?? domain.toLowerCase(),
	]);
};

// --- Followers ---

export async function addFollower(
	env: Env,
	f: { actorId: string; inboxUrl: string; sharedInboxUrl: string | null },
): Promise<void> {
	await run(
		env,
		`INSERT INTO ap_followers (actor_id, inbox_url, shared_inbox_url, created_at) VALUES (?1, ?2, ?3, ?4)
		 ON CONFLICT(actor_id) DO UPDATE SET inbox_url = excluded.inbox_url, shared_inbox_url = excluded.shared_inbox_url`,
		[f.actorId, f.inboxUrl, f.sharedInboxUrl, nowIso()],
	);
}

export const removeFollower = async (env: Env, actorId: string) => {
	await run(env, "DELETE FROM ap_followers WHERE actor_id = ?1", [actorId]);
};

export const countFollowers = (env: Env) => countTable(env, "ap_followers");

export async function listFollowers(env: Env): Promise<Recipient[]> {
	const rows = await all<{ actorId: string; inboxUrl: string; sharedInboxUrl: string | null }>(
		env,
		"SELECT actor_id AS actorId, inbox_url AS inboxUrl, shared_inbox_url AS sharedInboxUrl FROM ap_followers",
	);
	return rows.map((row) => ({
		id: new URL(row.actorId),
		inboxId: new URL(row.inboxUrl),
		endpoints: { sharedInbox: row.sharedInboxUrl ? new URL(row.sharedInboxUrl) : null },
	}));
}

// --- Interactions ---

const INTERACTION_SELECT = `id, note_id AS noteId, kind, actor_id AS actorId, actor_name AS actorName,
	actor_handle AS actorHandle, actor_avatar_url AS actorAvatarUrl, object_id AS objectId,
	content, url, published_at AS publishedAt, created_at AS createdAt, hidden`;

export async function insertInteraction(env: Env, i: InsertInteractionInput): Promise<void> {
	await run(
		env,
		`INSERT INTO ap_interactions (id, activity_id, note_id, kind, actor_id, actor_name, actor_handle, actor_avatar_url, object_id, content, url, published_at, created_at, hidden)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 0)
		 ON CONFLICT(note_id, actor_id, kind, object_id) DO NOTHING`,
		[
			i.id,
			i.activityId,
			i.noteId,
			i.kind,
			i.actorId,
			i.actorName,
			i.actorHandle,
			i.actorAvatarUrl,
			i.objectId,
			i.content,
			i.url,
			i.publishedAt,
			nowIso(),
		],
	);
}

export async function removeInteraction(
	env: Env,
	m: { activityId: string | null; actorId: string; kind: InteractionKind; objectId: string | null },
): Promise<void> {
	if (
		m.activityId &&
		changed(await run(env, "DELETE FROM ap_interactions WHERE activity_id = ?1", [m.activityId]))
	) {
		return;
	}
	if (m.objectId) {
		await run(
			env,
			"DELETE FROM ap_interactions WHERE actor_id = ?1 AND kind = ?2 AND object_id = ?3",
			[m.actorId, m.kind, m.objectId],
		);
	}
}

export const deleteInteractionsByObject = async (env: Env, objectId: string) => {
	await run(env, "DELETE FROM ap_interactions WHERE object_id = ?1", [objectId]);
};

/** With `noteId`: visible replies oldest-first; without: all replies (including hidden) newest-first. */
export async function listReplies(env: Env, noteId?: string): Promise<Interaction[]> {
	type RawInteraction = Omit<Interaction, "hidden"> & { hidden: number };
	const clause =
		noteId !== undefined
			? "note_id = ?1 AND kind = 'reply' AND hidden = 0 ORDER BY COALESCE(published_at, created_at) ASC, id ASC"
			: "kind = 'reply' ORDER BY COALESCE(published_at, created_at) DESC, id DESC";
	const rows = await all<RawInteraction>(
		env,
		`SELECT ${INTERACTION_SELECT} FROM ap_interactions WHERE ${clause}`,
		noteId !== undefined ? [noteId] : [],
	);
	return rows.map((row) => ({ ...row, hidden: row.hidden !== 0 }));
}

export async function interactionCounts(
	env: Env,
	noteIds?: string[],
): Promise<Map<string, InteractionCounts>> {
	const map = new Map<string, InteractionCounts>();
	if (noteIds?.length === 0) return map;
	const filter = noteIds ? "note_id IN (SELECT value FROM json_each(?1)) AND " : "";
	const rows = await all<{ noteId: string; kind: InteractionKind; total: number }>(
		env,
		`SELECT note_id AS noteId, kind, COUNT(*) AS total FROM ap_interactions WHERE ${filter}NOT (kind = 'reply' AND hidden = 1) GROUP BY note_id, kind`,
		noteIds ? [JSON.stringify(noteIds)] : [],
	);
	for (const row of rows) {
		const entry = map.get(row.noteId) ?? { replies: 0, likes: 0, announces: 0 };
		if (row.kind === "reply") entry.replies = row.total;
		else if (row.kind === "like") entry.likes = row.total;
		else entry.announces = row.total;
		map.set(row.noteId, entry);
	}
	return map;
}

export const setInteractionHidden = async (env: Env, id: string, hidden: boolean) =>
	changed(
		await run(env, "UPDATE ap_interactions SET hidden = ?2 WHERE id = ?1", [id, hidden ? 1 : 0]),
	);

export const deleteInteraction = async (env: Env, id: string) =>
	changed(await run(env, "DELETE FROM ap_interactions WHERE id = ?1", [id]));

export const deleteInteractionsForNote = async (env: Env, noteId: string) => {
	await run(env, "DELETE FROM ap_interactions WHERE note_id = ?1", [noteId]);
};

// --- Pending album ---

export async function upsertPendingAlbumPhoto(env: Env, p: PendingAlbumPhoto): Promise<void> {
	await run(
		env,
		`INSERT INTO ap_pending_album_photos (id, group_id, chat_id, message_id, file_id, file_unique_id, media_type, width, height, content, publish_date, arrived_at)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
		 ON CONFLICT(chat_id, message_id) DO UPDATE SET
		   file_id = excluded.file_id, file_unique_id = excluded.file_unique_id, media_type = excluded.media_type,
		   width = excluded.width, height = excluded.height, content = excluded.content, arrived_at = excluded.arrived_at`,
		[
			p.id,
			p.groupId,
			p.chatId,
			p.messageId,
			p.fileId,
			p.fileUniqueId,
			p.mediaType,
			p.width,
			p.height,
			p.content,
			p.publishDate.toISOString(),
			p.arrivedAt.toISOString(),
		],
	);
}

export async function listPendingAlbumPhotos(
	env: Env,
	chatId: number,
	groupId: string,
): Promise<PendingAlbumPhoto[]> {
	type RawPending = Omit<PendingAlbumPhoto, "publishDate" | "arrivedAt"> & {
		publishDate: string;
		arrivedAt: string;
	};
	const rows = await all<RawPending>(
		env,
		`SELECT id, group_id AS groupId, chat_id AS chatId, message_id AS messageId,
		   file_id AS fileId, file_unique_id AS fileUniqueId, media_type AS mediaType,
		   width, height, content, publish_date AS publishDate, arrived_at AS arrivedAt
		 FROM ap_pending_album_photos WHERE chat_id = ?1 AND group_id = ?2`,
		[chatId, groupId],
	);
	return rows.map(({ publishDate, arrivedAt, ...rest }) => ({
		...rest,
		publishDate: new Date(publishDate),
		arrivedAt: new Date(arrivedAt),
	}));
}

export async function deletePendingAlbumPhotosByIds(env: Env, ids: string[]): Promise<void> {
	if (ids.length === 0) return;
	await run(
		env,
		"DELETE FROM ap_pending_album_photos WHERE id IN (SELECT value FROM json_each(?1))",
		[JSON.stringify(ids)],
	);
}
