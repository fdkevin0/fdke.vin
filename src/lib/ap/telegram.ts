import { ulid } from "ulid";
import { z } from "zod";
import { sendNoteActivity } from "@/lib/ap/federation";
import * as store from "@/lib/ap/storage";
import { dbAll, dbFirst, dbRun } from "@/lib/db";

export const ALBUM_DEBOUNCE_MS = 3_000;

const entitySchema = z.looseObject({
	type: z.string(),
	offset: z.number().int(),
	length: z.number().int(),
	url: z.string().optional(),
	language: z.string().optional(),
});

const messageSchema = z.looseObject({
	message_id: z.number().int(),
	date: z.number(),
	chat: z.looseObject({ id: z.number() }),
	text: z.string().optional(),
	entities: z.array(entitySchema).optional(),
	caption: z.string().optional(),
	caption_entities: z.array(entitySchema).optional(),
	photo: z
		.array(
			z.looseObject({
				file_id: z.string(),
				file_unique_id: z.string(),
				width: z.number(),
				height: z.number(),
			}),
		)
		.optional(),
	media_group_id: z.string().optional(),
});

export const telegramUpdateSchema = z.looseObject({
	update_id: z.number().int(),
	channel_post: messageSchema.optional(),
	edited_channel_post: messageSchema.optional(),
});

export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>;

interface PhotoMeta {
	fileId: string;
	fileUniqueId: string;
	mediaType: string;
	width: number;
	height: number;
}

export interface PendingAlbumPhoto extends PhotoMeta {
	id: string;
	groupId: string;
	chatId: number;
	messageId: number;
	content: string;
	publishDate: string;
	arrivedAt: string;
}

// --- Pure parsing, entity-to-markdown & album debounce ---

const MARKERS = new Map<string, [string, string]>([
	["bold", ["**", "**"]],
	["italic", ["*", "*"]],
	["strikethrough", ["~~", "~~"]],
	["code", ["`", "`"]],
]);

function markersFor(e: z.infer<typeof entitySchema>): [string, string] | null {
	return (
		MARKERS.get(e.type) ??
		(e.type === "pre"
			? [`\`\`\`${e.language ?? ""}\n`, "\n```"]
			: e.type === "text_link" && e.url
				? ["[", `](${e.url})`]
				: null)
	);
}

/** Telegram offsets/lengths are UTF-16 code units; outer-first sort + unshifted closes nest cleanly. */
export function entitiesToMarkdown(text: string, entities: z.infer<typeof entitySchema>[]): string {
	if (entities.length === 0) return text;
	const opens = new Map<number, string[]>();
	const closes = new Map<number, string[]>();
	for (const entity of [...entities].sort((a, b) => a.offset - b.offset || b.length - a.length)) {
		const m = markersFor(entity);
		if (!m) continue;
		const end = entity.offset + entity.length;
		opens.set(entity.offset, [...(opens.get(entity.offset) ?? []), m[0]]);
		closes.set(end, [m[1], ...(closes.get(end) ?? [])]);
	}
	let out = "";
	for (let i = 0; i <= text.length; i++) {
		out += (closes.get(i)?.join("") ?? "") + (opens.get(i)?.join("") ?? "") + (text[i] ?? "");
	}
	return out;
}

export function parseChannelUpdate(update: TelegramUpdate, config: { allowedChatId: number }) {
	const kind = update.channel_post ? ("create" as const) : ("update" as const);
	const msg = update.channel_post ?? update.edited_channel_post;
	if (!msg || msg.chat.id !== config.allowedChatId) return { kind: "ignore" as const };

	const best = msg.photo?.length
		? msg.photo.reduce((a, b) => (b.width * b.height >= a.width * a.height ? b : a))
		: undefined;
	const photo: PhotoMeta | undefined = best && {
		fileId: best.file_id,
		fileUniqueId: best.file_unique_id,
		mediaType: "image/jpeg",
		width: best.width,
		height: best.height,
	};
	const rawText = msg.text ?? msg.caption;
	if (rawText === undefined && !photo) return { kind: "ignore" as const };

	return {
		kind,
		chatId: msg.chat.id,
		messageId: msg.message_id,
		content: rawText
			? entitiesToMarkdown(rawText, (msg.text ? msg.entities : msg.caption_entities) ?? [])
			: "",
		publishDate: new Date(msg.date * 1000),
		...(photo ? { photo } : {}),
		...(msg.media_group_id ? { mediaGroupId: msg.media_group_id } : {}),
	};
}

export function decideAlbumFinalization(
	rows: PendingAlbumPhoto[],
	now: Date,
	debounceMs = ALBUM_DEBOUNCE_MS,
) {
	if (rows.length === 0) return null;
	if (now.getTime() - Math.max(...rows.map((r) => Date.parse(r.arrivedAt))) < debounceMs) {
		return null;
	}
	const sorted = [...rows].sort((a, b) => a.messageId - b.messageId);
	return {
		anchorMessageId: (sorted[0] as PendingAlbumPhoto).messageId,
		publishDate: new Date(Math.min(...sorted.map((r) => Date.parse(r.publishDate)))),
		caption: sorted.find((r) => r.content !== "")?.content ?? "",
		photos: sorted,
	};
}

// --- Impure ingest (D1, R2, Telegram Bot API, Fedify delivery) ---

const ATTACHMENT_COLS =
	"id, note_id, r2_key, url, media_type, name, width, height, position, telegram_message_id";

async function findNoteId(
	env: Env,
	chatId: number,
	col: "telegram_message_id" | "telegram_media_group_id",
	val: number | string,
): Promise<string | null> {
	const row = await dbFirst<{ id: string }>(
		env.DATABASE,
		`SELECT id FROM ap_notes WHERE telegram_chat_id = ?1 AND ${col} = ?2`,
		chatId,
		val,
	);
	return row?.id ?? null;
}

const insertNote = (
	env: Env,
	id: string,
	content: string,
	publishedAt: string,
	updatedAt: string,
	chatId: number,
	messageId: number,
	mediaGroupId: string | null = null,
) =>
	dbRun(
		env.DATABASE,
		`INSERT INTO ap_notes (id, title, content, summary, published_at, updated_at, created_at, source, telegram_chat_id, telegram_message_id, telegram_media_group_id)
		 VALUES (?1, NULL, ?2, NULL, ?3, ?4, ?5, 'telegram', ?6, ?7, ?8)`,
		id,
		content,
		publishedAt,
		updatedAt,
		new Date().toISOString(),
		chatId,
		messageId,
		mediaGroupId,
	);

const updateNoteContent = (env: Env, id: string, content: string, updatedAt: string) =>
	dbRun(
		env.DATABASE,
		"UPDATE ap_notes SET content = ?2, summary = NULL, updated_at = ?3 WHERE id = ?1",
		id,
		content,
		updatedAt,
	);

async function downloadAndStorePhoto(env: Env, noteId: string, photo: PhotoMeta) {
	const meta = await fetch(
		`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(photo.fileId)}`,
	);
	if (!meta.ok) throw new Error(`Telegram getFile failed: ${meta.status} ${await meta.text()}`);
	const body = (await meta.json().catch(() => null)) as {
		ok?: boolean;
		result?: { file_path?: string };
	} | null;
	const filePath =
		body?.ok && typeof body.result?.file_path === "string" ? body.result.file_path : undefined;
	if (!filePath) throw new Error(`Telegram getFile returned no file_path for ${photo.fileId}`);

	const file = await fetch(
		`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`,
	);
	if (!file.ok) throw new Error(`Telegram file download failed: ${file.status}`);

	const r2Key = `notes/${noteId}/${photo.fileUniqueId}.jpg`;
	await env.AP_BUCKET.put(r2Key, await file.arrayBuffer(), {
		httpMetadata: { contentType: photo.mediaType },
	});
	return {
		id: ulid(),
		r2Key,
		url: `${store.MEDIA_PATH}${r2Key}`,
		mediaType: photo.mediaType,
		width: photo.width,
		height: photo.height,
	};
}

/** Upsert Album attachments by authoring message id: appends stragglers, replaces edits in place. */
async function upsertAlbumAttachments(
	env: Env,
	noteId: string,
	items: { messageId: number; photo: PhotoMeta }[],
) {
	const downloaded = await Promise.all(
		items.map(async ({ messageId, photo }) => ({
			messageId,
			a: await downloadAndStorePhoto(env, noteId, photo),
		})),
	);
	if (downloaded.length === 0) return;
	const sql = `INSERT INTO ap_note_attachments (${ATTACHMENT_COLS})
		VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7, (SELECT COALESCE(MAX(position) + 1, 0) FROM ap_note_attachments WHERE note_id = ?2), ?8)
		ON CONFLICT(note_id, telegram_message_id) WHERE telegram_message_id IS NOT NULL DO UPDATE SET
		  r2_key = excluded.r2_key, url = excluded.url, media_type = excluded.media_type,
		  name = excluded.name, width = excluded.width, height = excluded.height`;
	await env.DATABASE.batch(
		downloaded.map(({ messageId, a }) =>
			env.DATABASE.prepare(sql).bind(
				a.id,
				noteId,
				a.r2Key,
				a.url,
				a.mediaType,
				a.width,
				a.height,
				messageId,
			),
		),
	);
}

export async function applyChannelUpdate(
	env: Env,
	result: ReturnType<typeof parseChannelUpdate>,
): Promise<{ action: "ignored" | "buffered" } | { action: "created" | "updated"; noteId: string }> {
	if (result.kind === "ignore") return { action: "ignored" };
	if (result.mediaGroupId) {
		const groupId = result.mediaGroupId;
		const existingId = await findNoteId(env, result.chatId, "telegram_media_group_id", groupId);
		if (existingId) {
			if (result.content) {
				await updateNoteContent(env, existingId, result.content, new Date().toISOString());
			}
			if (result.photo) {
				await upsertAlbumAttachments(env, existingId, [
					{ messageId: result.messageId, photo: result.photo },
				]);
			}
			await sendNoteActivity(env, "Update", existingId);
			return { action: "updated", noteId: existingId };
		}
		if (result.photo) {
			await dbRun(
				env.DATABASE,
				`INSERT INTO ap_pending_album_photos (id, group_id, chat_id, message_id, file_id, file_unique_id, media_type, width, height, content, publish_date, arrived_at)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
				 ON CONFLICT(chat_id, message_id) DO UPDATE SET
				   file_id = excluded.file_id, file_unique_id = excluded.file_unique_id, media_type = excluded.media_type,
				   width = excluded.width, height = excluded.height, content = excluded.content, arrived_at = excluded.arrived_at`,
				ulid(),
				groupId,
				result.chatId,
				result.messageId,
				result.photo.fileId,
				result.photo.fileUniqueId,
				result.photo.mediaType,
				result.photo.width,
				result.photo.height,
				result.content,
				result.publishDate.toISOString(),
				new Date().toISOString(),
			);
		}
		await env.AP_DELIVERY_QUEUE.send(
			{
				kind: "AlbumFinalize",
				chatId: result.chatId,
				groupId,
			} satisfies store.AlbumFinalizeMessage,
			{ delaySeconds: Math.ceil(ALBUM_DEBOUNCE_MS / 1000) },
		);
		return { action: "buffered" };
	}

	// Look up by (chat, message) first so Telegram at-least-once retries update instead of colliding.
	const existingId = await findNoteId(env, result.chatId, "telegram_message_id", result.messageId);
	const publishedAt = result.publishDate.toISOString();
	const updatedAt = result.kind === "update" ? new Date().toISOString() : publishedAt;
	const noteId = existingId ?? ulid(result.publishDate.getTime());

	if (existingId) await updateNoteContent(env, existingId, result.content, updatedAt);
	else
		await insertNote(
			env,
			noteId,
			result.content,
			publishedAt,
			updatedAt,
			result.chatId,
			result.messageId,
		);

	const a = result.photo ? await downloadAndStorePhoto(env, noteId, result.photo) : null;
	await env.DATABASE.batch([
		env.DATABASE.prepare("DELETE FROM ap_note_attachments WHERE note_id = ?1").bind(noteId),
		...(a
			? [
					env.DATABASE.prepare(
						`INSERT INTO ap_note_attachments (${ATTACHMENT_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7, 0, NULL)`,
					).bind(a.id, noteId, a.r2Key, a.url, a.mediaType, a.width, a.height),
				]
			: []),
	]);
	await sendNoteActivity(env, existingId ? "Update" : "Create", noteId);
	return { action: existingId ? "updated" : "created", noteId };
}

export async function processAlbumFinalizeMessage(
	env: Env,
	message: store.AlbumFinalizeMessage,
): Promise<void> {
	const rows = await dbAll<PendingAlbumPhoto>(
		env.DATABASE,
		`SELECT id, group_id AS groupId, chat_id AS chatId, message_id AS messageId,
		   file_id AS fileId, file_unique_id AS fileUniqueId, media_type AS mediaType,
		   width, height, content, publish_date AS publishDate, arrived_at AS arrivedAt
		 FROM ap_pending_album_photos WHERE chat_id = ?1 AND group_id = ?2`,
		message.chatId,
		message.groupId,
	);
	const plan = decideAlbumFinalization(rows, new Date());
	if (!plan) return;

	const existingId = await findNoteId(
		env,
		message.chatId,
		"telegram_media_group_id",
		message.groupId,
	);
	const noteId = existingId ?? ulid(plan.publishDate.getTime());
	const publishedAt = plan.publishDate.toISOString();
	if (!existingId) {
		await insertNote(
			env,
			noteId,
			plan.caption,
			publishedAt,
			publishedAt,
			message.chatId,
			plan.anchorMessageId,
			message.groupId,
		);
	} else if (plan.caption) {
		await updateNoteContent(env, noteId, plan.caption, new Date().toISOString());
	}

	await upsertAlbumAttachments(
		env,
		noteId,
		plan.photos.map((photo) => ({ messageId: photo.messageId, photo })),
	);
	await sendNoteActivity(env, existingId ? "Update" : "Create", noteId);
	// Delete ONLY the read row ids so any photo arriving mid-finalize survives for its own debounce check.
	await dbRun(
		env.DATABASE,
		"DELETE FROM ap_pending_album_photos WHERE id IN (SELECT value FROM json_each(?1))",
		JSON.stringify(rows.map((r) => r.id)),
	);
}
