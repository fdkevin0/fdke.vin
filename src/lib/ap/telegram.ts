import { ulid } from "ulid";
import { z } from "zod";
import { sendNoteActivity } from "@/lib/ap/federation";
import * as store from "@/lib/ap/storage";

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
	edit_date: z.number().optional(),
	chat: z.looseObject({ id: z.number(), type: z.string(), title: z.string().optional() }),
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
				file_size: z.number().optional(),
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

export type TelegramMessageEntity = z.infer<typeof entitySchema>;
export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>;

export interface ParsedPhoto {
	fileId: string;
	fileUniqueId: string;
	mediaType: string;
	width: number;
	height: number;
}

export interface ParsedNoteInput {
	chatId: number;
	messageId: number;
	content: string;
	publishDate: Date;
	photo?: ParsedPhoto;
	mediaGroupId?: string;
}

export type ChannelUpdateResult =
	{ kind: "ignore" } | ({ kind: "create" | "update" } & ParsedNoteInput);

export type IngestOutcome =
	{ action: "ignored" | "buffered" } | { action: "created" | "updated"; noteId: string };

export interface AlbumFinalization {
	anchorMessageId: number;
	publishDate: Date;
	caption: string;
	photos: store.PendingAlbumPhoto[];
}

// --- Pure parsing, entity-to-markdown & album debounce ---

const MARKERS: Record<string, [string, string]> = {
	bold: ["**", "**"],
	italic: ["*", "*"],
	strikethrough: ["~~", "~~"],
	code: ["`", "`"],
};

function markersFor(e: TelegramMessageEntity): [string, string] | null {
	return (
		MARKERS[e.type] ??
		(e.type === "pre"
			? [`\`\`\`${e.language ?? ""}\n`, "\n```"]
			: e.type === "text_link" && e.url
				? ["[", `](${e.url})`]
				: null)
	);
}

/** Telegram offsets/lengths are UTF-16 code units; outer-first sort + unshifted closes nest cleanly. */
export function entitiesToMarkdown(text: string, entities: TelegramMessageEntity[]): string {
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

export function parseChannelUpdate(
	update: TelegramUpdate,
	config: { allowedChatId: number },
): ChannelUpdateResult {
	const kind = update.channel_post ? "create" : "update";
	const msg = update.channel_post ?? update.edited_channel_post;
	if (!msg || msg.chat.id !== config.allowedChatId) return { kind: "ignore" };

	const best = msg.photo?.length
		? msg.photo.reduce((a, b) => (b.width * b.height >= a.width * a.height ? b : a))
		: undefined;
	const photo: ParsedPhoto | undefined = best && {
		fileId: best.file_id,
		fileUniqueId: best.file_unique_id,
		mediaType: "image/jpeg",
		width: best.width,
		height: best.height,
	};
	const rawText = msg.text ?? msg.caption;
	if (rawText === undefined && !photo) return { kind: "ignore" };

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
	rows: store.PendingAlbumPhoto[],
	now: Date,
	debounceMs = ALBUM_DEBOUNCE_MS,
): AlbumFinalization | null {
	if (rows.length === 0) return null;
	if (now.getTime() - Math.max(...rows.map((r) => r.arrivedAt.getTime())) < debounceMs) return null;
	const sorted = [...rows].sort((a, b) => a.messageId - b.messageId);
	const [first] = sorted;
	if (!first) return null;
	return {
		anchorMessageId: first.messageId,
		publishDate: new Date(Math.min(...sorted.map((r) => r.publishDate.getTime()))),
		caption: sorted.find((r) => r.content !== "")?.content ?? "",
		photos: sorted,
	};
}

// --- Impure ingest (D1, R2, Telegram Bot API, Fedify delivery) ---

const getFileSchema = z.object({
	ok: z.boolean(),
	result: z.object({ file_path: z.string().optional() }).optional(),
});

async function downloadAndStorePhoto(
	env: Env,
	noteId: string,
	photo: ParsedPhoto,
): Promise<store.InsertAttachmentInput> {
	const meta = await fetch(
		`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(photo.fileId)}`,
	);
	if (!meta.ok) throw new Error(`Telegram getFile failed: ${meta.status} ${await meta.text()}`);
	const parsed = getFileSchema.safeParse(await meta.json().catch(() => null));
	const filePath = parsed.success && parsed.data.ok ? parsed.data.result?.file_path : undefined;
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
		name: null,
		width: photo.width,
		height: photo.height,
	};
}

export async function applyChannelUpdate(
	env: Env,
	result: ChannelUpdateResult,
): Promise<IngestOutcome> {
	if (result.kind === "ignore") return { action: "ignored" };
	if (result.mediaGroupId) return applyAlbumMessage(env, result.mediaGroupId, result);

	// Look up by (chat, message) first so Telegram at-least-once retries update instead of colliding.
	const existingId = await store.findNoteIdByTelegram(env, result.chatId, {
		messageId: result.messageId,
	});
	const updatedAt =
		result.kind === "update" ? new Date().toISOString() : result.publishDate.toISOString();
	const noteId = existingId ?? ulid(result.publishDate.getTime());

	if (existingId) {
		await store.updateNoteContent(env, existingId, result.content, updatedAt);
	} else {
		await store.insertNote(env, {
			id: noteId,
			content: result.content,
			publishedAt: result.publishDate.toISOString(),
			updatedAt,
			telegramChatId: result.chatId,
			telegramMessageId: result.messageId,
		});
	}
	await store.replaceNoteAttachments(
		env,
		noteId,
		result.photo ? [await downloadAndStorePhoto(env, noteId, result.photo)] : [],
	);
	await sendNoteActivity(env, existingId ? "Update" : "Create", noteId);
	return { action: existingId ? "updated" : "created", noteId };
}

async function applyAlbumMessage(
	env: Env,
	groupId: string,
	msg: ParsedNoteInput,
): Promise<IngestOutcome> {
	// Post-finalize straggler or edit: upsert attachment in place and emit follow-up Update.
	const existingNoteId = await store.findNoteIdByTelegram(env, msg.chatId, {
		mediaGroupId: groupId,
	});
	if (existingNoteId) {
		if (msg.content) {
			await store.updateNoteContent(env, existingNoteId, msg.content, new Date().toISOString());
		}
		if (msg.photo) {
			await store.upsertNoteAttachmentByMessage(
				env,
				existingNoteId,
				msg.messageId,
				await downloadAndStorePhoto(env, existingNoteId, msg.photo),
			);
		}
		await sendNoteActivity(env, "Update", existingNoteId);
		return { action: "updated", noteId: existingNoteId };
	}

	if (msg.photo) {
		await store.upsertPendingAlbumPhoto(env, {
			id: ulid(),
			groupId,
			chatId: msg.chatId,
			messageId: msg.messageId,
			...msg.photo,
			content: msg.content,
			publishDate: msg.publishDate,
			arrivedAt: new Date(),
		});
	}
	await env.AP_DELIVERY_QUEUE.send(
		{ kind: "AlbumFinalize", chatId: msg.chatId, groupId } satisfies store.AlbumFinalizeMessage,
		{ delaySeconds: Math.ceil(ALBUM_DEBOUNCE_MS / 1000) },
	);
	return { action: "buffered" };
}

export async function processAlbumFinalizeMessage(
	env: Env,
	message: store.AlbumFinalizeMessage,
): Promise<void> {
	const rows = await store.listPendingAlbumPhotos(env, message.chatId, message.groupId);
	const plan = decideAlbumFinalization(rows, new Date());
	if (!plan) return;

	const existingId = await store.findNoteIdByTelegram(env, message.chatId, {
		mediaGroupId: message.groupId,
	});
	const noteId = existingId ?? ulid(plan.publishDate.getTime());
	if (!existingId) {
		await store.insertNote(env, {
			id: noteId,
			content: plan.caption,
			publishedAt: plan.publishDate.toISOString(),
			telegramChatId: message.chatId,
			telegramMessageId: plan.anchorMessageId,
			telegramMediaGroupId: message.groupId,
		});
	} else if (plan.caption) {
		await store.updateNoteContent(env, noteId, plan.caption, new Date().toISOString());
	}

	const downloaded = await Promise.all(
		plan.photos.map(async (photo) => ({
			messageId: photo.messageId,
			attachment: await downloadAndStorePhoto(env, noteId, photo),
		})),
	);
	for (const { messageId, attachment } of downloaded) {
		await store.upsertNoteAttachmentByMessage(env, noteId, messageId, attachment);
	}

	await sendNoteActivity(env, existingId ? "Update" : "Create", noteId);
	// Delete ONLY the read row ids so any photo arriving mid-finalize survives for its own debounce check.
	await store.deletePendingAlbumPhotosByIds(
		env,
		rows.map((r) => r.id),
	);
}
