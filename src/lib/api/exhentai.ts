import { HttpError } from "@/lib/api/http";
import { getCloudflareEnv } from "@/lib/cloudflare-runtime";

const UPSTREAM_TIMEOUT_MS = 10_000;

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

export async function getExhentaiTorrentInfo(gid: string, token: string): Promise<TorrentInfo> {
	const cookie = await getExhentaiCookie();
	const parser = new TorrentParser(cookie);
	await parser.init(`https://exhentai.org/gallerytorrents.php?gid=${gid}&t=${token}`);
	return parser.getInfo();
}

async function getExhentaiCookie(): Promise<string> {
	const runtimeEnv = await getCloudflareEnv<Env>();
	const cookie = runtimeEnv.EXHENTAI_COOKIE?.trim();

	if (!cookie) {
		throw new Error("EXHENTAI_COOKIE is not configured");
	}

	return cookie;
}

/** Reassemble text chunks split across streaming HTMLRewriter boundaries. */
function onBufferedText(
	handler: (value: string) => void,
	onElement?: (element: Element) => void,
): HTMLRewriterElementContentHandlers {
	let buffer = "";
	return {
		element(element) {
			buffer = "";
			onElement?.(element);
		},
		text(chunk) {
			buffer += chunk.text;
			if (chunk.lastInTextNode) {
				const value = buffer.trim();
				buffer = "";
				if (value) handler(value);
			}
		},
	};
}

class TorrentParser {
	private info: TorrentInfo = {
		torrents: [],
	};

	constructor(private readonly cookie: string) {}

	async init(link: string): Promise<void> {
		if (!link) {
			throw new HttpError(400, "Invalid link: link cannot be empty");
		}

		const response = await this.sendRequest(link);
		await this.parseTorrentInfo(response);
	}

	getInfo(): TorrentInfo {
		return structuredClone(this.info);
	}

	private async parseTorrentInfo(response: Response): Promise<void> {
		const info: TorrentInfo = {
			torrents: [],
		};
		let title = "";

		const transformed = new HTMLRewriter()
			.on("h1", {
				text(chunk) {
					title += chunk.text;
				},
			})
			.on("form input[name='gtid']", {
				element(element) {
					const torrentId = element.getAttribute("value");
					info.torrents.push(torrentId ? { torrentId } : {});
				},
			})
			.on(
				"form tr:first-child > td:nth-child(1) span:nth-child(2)",
				onBufferedText((value) => {
					const torrent = info.torrents.at(-1);
					if (torrent) torrent.postedDate = value;
				}),
			)
			.on(
				"form tr:first-child > td:nth-child(2)",
				onBufferedText((value) => {
					const torrent = info.torrents.at(-1);
					if (torrent) torrent.size = value;
				}),
			)
			.on(
				"form tr:first-child > td:nth-child(4)",
				onBufferedText((value) => {
					const torrent = info.torrents.at(-1);
					const parsed = Number.parseInt(value, 10);
					if (torrent && Number.isFinite(parsed)) torrent.seeds = parsed;
				}),
			)
			.on(
				"form tr:first-child > td:nth-child(5)",
				onBufferedText((value) => {
					const torrent = info.torrents.at(-1);
					const parsed = Number.parseInt(value, 10);
					if (torrent && Number.isFinite(parsed)) torrent.peers = parsed;
				}),
			)
			.on(
				"form tr:first-child > td:nth-child(6)",
				onBufferedText((value) => {
					const torrent = info.torrents.at(-1);
					const parsed = Number.parseInt(value, 10);
					if (torrent && Number.isFinite(parsed)) torrent.downloads = parsed;
				}),
			)
			.on(
				"form tr:nth-child(2) > td:nth-child(1)",
				onBufferedText((value) => {
					const torrent = info.torrents.at(-1);
					if (torrent) torrent.uploader = value;
				}),
			)
			.on(
				"form tr td a[onclick]",
				onBufferedText(
					(value) => {
						const torrent = info.torrents.at(-1);
						if (torrent) torrent.torrentName = value;
					},
					(element) => {
						const torrent = info.torrents.at(-1);
						const href = element.getAttribute("href");
						if (torrent && href) torrent.torrentUrl = href;
					},
				),
			)
			.transform(response);

		if (transformed.body) {
			await transformed.body.pipeTo(new WritableStream());
		}

		const trimmedTitle = title.trim();
		if (trimmedTitle) info.title = trimmedTitle;

		this.info = info;
	}

	private async sendRequest(url: string): Promise<Response> {
		const response = await fetch(url, {
			headers: {
				cookie: this.cookie,
				"User-Agent": USER_AGENT,
			},
			signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
		});

		if (response.status === 404) {
			throw new HttpError(404, "Torrent page not found");
		}

		if (!response.ok) {
			throw new HttpError(502, `Failed to load torrent data: HTTP ${response.status}`);
		}

		return response;
	}
}

const USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";
