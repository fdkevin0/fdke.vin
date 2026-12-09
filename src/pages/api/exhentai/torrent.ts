export const prerender = false;

import { env } from "cloudflare:workers";
import { apiRoute, fetchUpstream, HttpError, onBufferedText } from "@/lib/api/http";

type Torrent = {
	postedDate?: string;
	size?: string;
	seeds?: number;
	peers?: number;
	downloads?: number;
	uploader?: string;
	torrentUrl?: string;
	torrentName?: string;
	torrentId?: string;
};

const FIELDS: readonly [string, keyof Torrent, boolean?][] = [
	["form tr:first-child > td:nth-child(1) span:nth-child(2)", "postedDate"],
	["form tr:first-child > td:nth-child(2)", "size"],
	["form tr:nth-child(2) > td:nth-child(1)", "uploader"],
	["form tr:first-child > td:nth-child(4)", "seeds", true],
	["form tr:first-child > td:nth-child(5)", "peers", true],
	["form tr:first-child > td:nth-child(6)", "downloads", true],
];

async function parseTorrentInfo(response: Response) {
	const info: { title?: string; torrents: Torrent[] } = { torrents: [] };
	let title = "";
	const onLast = (
		onText: (t: Torrent, v: string) => void,
		onEl?: (t: Torrent, el: Element) => void,
	) =>
		onBufferedText(
			(v) => {
				const t = info.torrents.at(-1);
				if (t) onText(t, v);
			},
			onEl &&
				((el) => {
					const t = info.torrents.at(-1);
					if (t) onEl(t, el);
				}),
		);

	const rewriter = new HTMLRewriter()
		.on("h1", {
			text: (c) => {
				title += c.text;
			},
		})
		.on("form input[name='gtid']", {
			element(el) {
				const torrentId = el.getAttribute("value");
				info.torrents.push(torrentId ? { torrentId } : {});
			},
		})
		.on(
			"form tr td a[onclick]",
			onLast(
				(t, v) => {
					t.torrentName = v;
				},
				(t, el) => {
					const href = el.getAttribute("href");
					if (href) t.torrentUrl = href;
				},
			),
		);

	for (const [selector, field, isNum] of FIELDS) {
		rewriter.on(
			selector,
			onLast((t, v) => {
				if (isNum) {
					const n = Number.parseInt(v, 10);
					if (Number.isFinite(n)) (t as Record<string, unknown>)[field] = n;
				} else {
					(t as Record<string, unknown>)[field] = v;
				}
			}),
		);
	}

	await rewriter.transform(response).body?.pipeTo(new WritableStream());
	if (title.trim()) info.title = title.trim();
	return info;
}

export const GET = apiRoute(
	"exhentai.torrent",
	"Failed to fetch ExHentai torrent data",
	async ({ url }) => {
		const gid = url.searchParams.get("gid")?.trim();
		const token = url.searchParams.get("t")?.trim();
		if (!gid || !token)
			throw new HttpError(400, "Missing required parameters: gid and t are required");
		const cookie = env.EXHENTAI_COOKIE?.trim();
		if (!cookie) throw new Error("EXHENTAI_COOKIE is not configured");

		const params = new URLSearchParams({ gid, t: token });
		const res = await fetchUpstream(`https://exhentai.org/gallerytorrents.php?${params}`, {
			cookie,
		});
		if (res.status === 404) throw new HttpError(404, "Torrent page not found");
		if (!res.ok) throw new HttpError(502, `Failed to load torrent data: HTTP ${res.status}`);
		return parseTorrentInfo(res);
	},
);
