import { dbAll, dbChanged, dbFirst, dbRun } from "@/lib/db";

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

const NOTE_SELECT =
	"id, title, content, summary, published_at AS publishedAt, updated_at AS updatedAt, source";

type RawNote = Omit<Note, "publishDate" | "updatedDate"> & {
	publishedAt: string;
	updatedAt: string;
};
const toNote = ({ publishedAt, updatedAt, ...rest }: RawNote): Note => ({
	...rest,
	publishDate: new Date(publishedAt),
	updatedDate: new Date(updatedAt),
});

const countTable = async (env: Env, table: "ap_notes" | "ap_followers") =>
	(await dbFirst<{ total: number }>(env.DATABASE, `SELECT COUNT(*) AS total FROM ${table}`))
		?.total ?? 0;

export async function getNoteById(env: Env, id: string): Promise<Note | null> {
	const row = await dbFirst<RawNote>(
		env.DATABASE,
		`SELECT ${NOTE_SELECT} FROM ap_notes WHERE id = ?1`,
		id,
	);
	return row ? toNote(row) : null;
}

export async function listNotes(
	env: Env,
	opts?: { limit?: number; offset?: number },
): Promise<Note[]> {
	const paged = opts?.limit != null;
	const rows = await dbAll<RawNote>(
		env.DATABASE,
		`SELECT ${NOTE_SELECT} FROM ap_notes ORDER BY published_at DESC, id DESC${paged ? " LIMIT ?1 OFFSET ?2" : ""}`,
		...(paged ? [opts.limit, opts.offset ?? 0] : []),
	);
	return rows.map(toNote);
}

export const countNotes = (env: Env) => countTable(env, "ap_notes");
export const countFollowers = (env: Env) => countTable(env, "ap_followers");
export const deleteNote = (env: Env, id: string) =>
	dbChanged(env.DATABASE, "DELETE FROM ap_notes WHERE id = ?1", id);

export const listNoteAttachments = (env: Env, noteId: string) =>
	dbAll<NoteAttachment>(
		env.DATABASE,
		"SELECT id, url, media_type AS mediaType, name, width, height FROM ap_note_attachments WHERE note_id = ?1 ORDER BY position ASC",
		noteId,
	);

export function domainOf(actorId: string): string | null {
	for (const candidate of [actorId, `https://${actorId}`]) {
		try {
			const host = new URL(candidate).host.toLowerCase();
			if (host) return host;
		} catch {}
	}
	return null;
}

export const listBlockedDomains = (env: Env) =>
	dbAll<{ domain: string; reason: string | null; createdAt: string }>(
		env.DATABASE,
		"SELECT domain, reason, created_at AS createdAt FROM ap_blocklist ORDER BY created_at DESC",
	);

export async function addBlockedDomain(
	env: Env,
	input: { domain: string; reason?: string | null },
): Promise<string | null> {
	const domain = domainOf(input.domain);
	if (!domain) return null;
	await dbRun(
		env.DATABASE,
		"INSERT INTO ap_blocklist (domain, reason, created_at) VALUES (?1, ?2, ?3) ON CONFLICT(domain) DO UPDATE SET reason = excluded.reason",
		domain,
		input.reason ?? null,
		new Date().toISOString(),
	);
	return domain;
}

export const removeBlockedDomain = async (env: Env, domain: string) => {
	await dbRun(
		env.DATABASE,
		"DELETE FROM ap_blocklist WHERE domain = ?1",
		domainOf(domain) ?? domain.toLowerCase(),
	);
};

/** With `noteId`: visible replies oldest-first; without: all replies (including hidden) newest-first. */
export async function listReplies(env: Env, noteId?: string): Promise<Interaction[]> {
	type RawInteraction = Omit<Interaction, "hidden"> & { hidden: number };
	const clause =
		noteId !== undefined
			? "note_id = ?1 AND kind = 'reply' AND hidden = 0 ORDER BY COALESCE(published_at, created_at) ASC, id ASC"
			: "kind = 'reply' ORDER BY COALESCE(published_at, created_at) DESC, id DESC";
	const rows = await dbAll<RawInteraction>(
		env.DATABASE,
		`SELECT id, note_id AS noteId, kind, actor_id AS actorId, actor_name AS actorName,
			actor_handle AS actorHandle, actor_avatar_url AS actorAvatarUrl, object_id AS objectId,
			content, url, published_at AS publishedAt, created_at AS createdAt, hidden
		 FROM ap_interactions WHERE ${clause}`,
		...(noteId !== undefined ? [noteId] : []),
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
	const rows = await dbAll<{ noteId: string; kind: InteractionKind; total: number }>(
		env.DATABASE,
		`SELECT note_id AS noteId, kind, COUNT(*) AS total FROM ap_interactions WHERE ${filter}NOT (kind = 'reply' AND hidden = 1) GROUP BY note_id, kind`,
		...(noteIds ? [JSON.stringify(noteIds)] : []),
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

export const setInteractionHidden = (env: Env, id: string, hidden: boolean) =>
	dbChanged(
		env.DATABASE,
		"UPDATE ap_interactions SET hidden = ?2 WHERE id = ?1",
		id,
		hidden ? 1 : 0,
	);

export const deleteInteraction = (env: Env, id: string) =>
	dbChanged(env.DATABASE, "DELETE FROM ap_interactions WHERE id = ?1", id);

export const deleteInteractionsForNote = async (env: Env, noteId: string) => {
	await dbRun(env.DATABASE, "DELETE FROM ap_interactions WHERE note_id = ?1", noteId);
};
