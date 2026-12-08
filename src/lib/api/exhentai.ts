import { fetchUpstream, onBufferedText } from "@/lib/api/dlsite";
import { HttpError } from "@/lib/api/http";
import { getCloudflareEnv } from "@/lib/cloudflare-runtime";

export interface TorrentInfo {
	title?: string;
	torrents: Torrent[];
}

export interface Torrent {
	postedDate?: string;
	size?: string;
	seeds?: number;
	peers?: number;
	downloads?: number;
	uploader?: string;
	torrentUrl?: string;
	torrentName?: string;
	torrentId?: string;
}

const STRING_FIELDS = [
	["form tr:first-child > td:nth-child(1) span:nth-child(2)", "postedDate"],
	["form tr:first-child > td:nth-child(2)", "size"],
	["form tr:nth-child(2) > td:nth-child(1)", "uploader"],
] as const;

const NUMBER_FIELDS = [
	["form tr:first-child > td:nth-child(4)", "seeds"],
	["form tr:first-child > td:nth-child(5)", "peers"],
	["form tr:first-child > td:nth-child(6)", "downloads"],
] as const;

export async function getExhentaiTorrentInfo(gid: string, token: string): Promise<TorrentInfo> {
	const cookie = (await getCloudflareEnv<Env>()).EXHENTAI_COOKIE?.trim();
	if (!cookie) throw new Error("EXHENTAI_COOKIE is not configured");

	const response = await fetchUpstream(
		`https://exhentai.org/gallerytorrents.php?gid=${gid}&t=${token}`,
		{ cookie },
	);
	if (response.status === 404) throw new HttpError(404, "Torrent page not found");
	if (!response.ok) {
		throw new HttpError(502, `Failed to load torrent data: HTTP ${response.status}`);
	}

	return parseTorrentInfo(response);
}

async function parseTorrentInfo(response: Response): Promise<TorrentInfo> {
	const info: TorrentInfo = { torrents: [] };
	let title = "";
	const onLast = (
		onText: (torrent: Torrent, value: string) => void,
		onElement?: (torrent: Torrent, element: Element) => void,
	) =>
		onBufferedText(
			(value) => {
				const torrent = info.torrents.at(-1);
				if (torrent) onText(torrent, value);
			},
			onElement &&
				((element) => {
					const torrent = info.torrents.at(-1);
					if (torrent) onElement(torrent, element);
				}),
		);

	const rewriter = new HTMLRewriter()
		.on("h1", {
			text(chunk) {
				title += chunk.text;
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
				(torrent, value) => {
					torrent.torrentName = value;
				},
				(torrent, el) => {
					const href = el.getAttribute("href");
					if (href) torrent.torrentUrl = href;
				},
			),
		);

	for (const [selector, field] of STRING_FIELDS) {
		rewriter.on(
			selector,
			onLast((torrent, value) => {
				torrent[field] = value;
			}),
		);
	}
	for (const [selector, field] of NUMBER_FIELDS) {
		rewriter.on(
			selector,
			onLast((torrent, value) => {
				const parsed = Number.parseInt(value, 10);
				if (Number.isFinite(parsed)) torrent[field] = parsed;
			}),
		);
	}

	await rewriter.transform(response).body?.pipeTo(new WritableStream());
	if (title.trim()) info.title = title.trim();
	return info;
}
