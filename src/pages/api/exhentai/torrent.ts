export const prerender = false;

import { getExhentaiTorrentInfo } from "@/lib/api/exhentai";
import { apiRoute, HttpError } from "@/lib/api/http";

export const GET = apiRoute(
	"exhentai.torrent",
	"Failed to fetch ExHentai torrent data",
	({ url }) => {
		const gid = url.searchParams.get("gid")?.trim();
		const token = url.searchParams.get("t")?.trim();
		if (!gid || !token) {
			throw new HttpError(400, "Missing required parameters: gid and t are required");
		}
		return getExhentaiTorrentInfo(gid, token);
	},
);
