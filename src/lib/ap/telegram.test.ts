import { describe, expect, it } from "vitest";
import {
	ALBUM_DEBOUNCE_MS,
	decideAlbumFinalization,
	entitiesToMarkdown,
	type PendingAlbumPhoto,
	parseChannelUpdate,
	type TelegramUpdate,
} from "@/lib/ap/telegram";

const CHAT_ID = -1001234567890;
const NOW = new Date("2024-03-09T16:00:10.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const post = (overrides: Record<string, unknown> = {}) => ({
	message_id: 42,
	date: 1_710_000_000,
	chat: { id: CHAT_ID },
	text: "Hello from the channel",
	...overrides,
});

const parse = (update: unknown) =>
	parseChannelUpdate(update as TelegramUpdate, { allowedChatId: CHAT_ID });

const pending = (overrides: Partial<PendingAlbumPhoto> = {}): PendingAlbumPhoto => ({
	id: "row-1",
	groupId: "album-1",
	chatId: CHAT_ID,
	messageId: 100,
	fileId: "file-1",
	fileUniqueId: "u1",
	mediaType: "image/jpeg",
	width: 1280,
	height: 853,
	content: "",
	publishDate: "2024-03-09T16:00:00.000Z",
	arrivedAt: ago(4_000),
	...overrides,
});

describe("parseChannelUpdate", () => {
	it("maps channel_post/edited_channel_post and ignores disallowed/empty updates", () => {
		expect(parse({ update_id: 1, channel_post: post() })).toEqual({
			kind: "create",
			chatId: CHAT_ID,
			messageId: 42,
			content: "Hello from the channel",
			publishDate: new Date("2024-03-09T16:00:00.000Z"),
		});
		expect(parse({ update_id: 2, edited_channel_post: post({ text: "Edited" }) })).toMatchObject({
			kind: "update",
			messageId: 42,
			content: "Edited",
		});
		expect(parse({ update_id: 3, channel_post: post({ chat: { id: -999 } }) })).toEqual({
			kind: "ignore",
		});
		expect(parse({ update_id: 4, message: post() })).toEqual({ kind: "ignore" });
		expect(parse({ update_id: 5, channel_post: post({ text: undefined }) })).toEqual({
			kind: "ignore",
		});
	});

	it("extracts largest photo, formatted caption/text entities, photo-only posts, and media_group_id", () => {
		const album = parse({
			update_id: 6,
			channel_post: post({
				text: undefined,
				caption: "A sunset",
				caption_entities: [{ type: "italic", offset: 0, length: 8 }],
				media_group_id: "12345",
				photo: [
					{ file_id: "small", file_unique_id: "u1", width: 90, height: 60 },
					{ file_id: "large", file_unique_id: "u2", width: 1280, height: 853 },
				],
			}),
		});
		expect(album).toMatchObject({
			kind: "create",
			content: "*A sunset*",
			mediaGroupId: "12345",
			photo: {
				fileId: "large",
				fileUniqueId: "u2",
				mediaType: "image/jpeg",
				width: 1280,
				height: 853,
			},
		});

		const photoOnly = parse({
			update_id: 7,
			channel_post: post({
				text: undefined,
				photo: [{ file_id: "f", file_unique_id: "u", width: 100, height: 100 }],
			}),
		});
		expect(photoOnly).toMatchObject({ kind: "create", content: "", photo: { fileId: "f" } });

		const formatted = parse({
			update_id: 8,
			channel_post: post({
				text: "bold and a link",
				entities: [
					{ type: "bold", offset: 0, length: 4 },
					{ type: "text_link", offset: 11, length: 4, url: "https://fdke.vin" },
				],
			}),
		});
		expect(formatted).toMatchObject({
			kind: "create",
			content: "**bold** and a [link](https://fdke.vin)",
		});
	});
});

describe("entitiesToMarkdown", () => {
	it("converts inline styles, links, fenced code, nested entities, and UTF-16 emoji offsets", () => {
		expect(entitiesToMarkdown("just text", [])).toBe("just text");
		expect(
			entitiesToMarkdown("b i s c", [
				{ type: "bold", offset: 0, length: 1 },
				{ type: "italic", offset: 2, length: 1 },
				{ type: "strikethrough", offset: 4, length: 1 },
				{ type: "code", offset: 6, length: 1 },
			]),
		).toBe("**b** *i* ~~s~~ `c`");
		expect(
			entitiesToMarkdown("see docs", [
				{ type: "text_link", offset: 4, length: 4, url: "https://example.com" },
			]),
		).toBe("see [docs](https://example.com)");
		expect(
			entitiesToMarkdown("code", [{ type: "pre", offset: 0, length: 4, language: "ts" }]),
		).toBe("```ts\ncode\n```");
		expect(
			entitiesToMarkdown("abcd", [
				{ type: "bold", offset: 0, length: 4 },
				{ type: "italic", offset: 1, length: 2 },
			]),
		).toBe("**a*bc*d**");
		expect(entitiesToMarkdown("🚀 hi", [{ type: "bold", offset: 3, length: 2 }])).toBe("🚀 **hi**");
		expect(entitiesToMarkdown("@someone", [{ type: "mention", offset: 0, length: 8 }])).toBe(
			"@someone",
		);
		expect(
			entitiesToMarkdown("hi", [
				{ type: "toString", offset: 0, length: 2 },
				{ type: "constructor", offset: 0, length: 2 },
			]),
		).toBe("hi");
	});
});

describe("decideAlbumFinalization", () => {
	it("waits when empty or within debounce, and finalizes ordered by messageId once quiet", () => {
		expect(decideAlbumFinalization([], NOW)).toBeNull();
		expect(
			decideAlbumFinalization(
				[
					pending({ id: "a", messageId: 1, arrivedAt: ago(5_000) }),
					pending({ id: "b", messageId: 2, arrivedAt: ago(500) }),
				],
				NOW,
			),
		).toBeNull();
		expect(
			decideAlbumFinalization([pending({ arrivedAt: ago(ALBUM_DEBOUNCE_MS) })], NOW)?.caption,
		).toBe("");

		const plan = decideAlbumFinalization(
			[
				pending({ id: "c", messageId: 103, fileId: "f3", publishDate: "2024-03-09T16:00:05.000Z" }),
				pending({ id: "a", messageId: 101, fileId: "f1", publishDate: "2024-03-09T16:00:00.000Z" }),
				pending({
					id: "b",
					messageId: 102,
					fileId: "f2",
					content: "**bold** caption",
					publishDate: "2024-03-09T16:00:02.000Z",
				}),
			],
			NOW,
		);
		expect(plan?.anchorMessageId).toBe(101);
		expect(plan?.caption).toBe("**bold** caption");
		expect(plan?.publishDate.toISOString()).toBe("2024-03-09T16:00:00.000Z");
		expect(plan?.photos.map((p) => p.fileId)).toEqual(["f1", "f2", "f3"]);
	});
});
