export const prerender = false;

import { z } from "zod";
import { apiRoute, fetchUpstream, HttpError, onBufferedText } from "@/lib/api/http";

const LOCALES = new Set(["ja_JP", "zh_CN", "zh_TW", "en_US"]);
const named = z.object({ name: z.string() });
const edition = z.object({ lang: z.string() });
const str = () => z.string().default("");

// Sparse works omit optional metadata; defaults prevent crashes while z.object drops unknown keys.
const productSchema = z.object({
	workno: z.string(),
	work_name: z.string(),
	maker_id: str(),
	maker_name: str(),
	maker_name_en: str(),
	series_id: str(),
	series_name: str(),
	age_category: z.number().default(0),
	age_category_string: str(),
	regist_date: str(),
	update_date: str(),
	genres: z.array(named).default([]),
	editions: z.union([z.array(edition), z.record(z.string(), edition)]).default([]),
	creaters: z
		.object({
			created_by: z.array(named).default([]),
			scenario_by: z.array(named).default([]),
			illust_by: z.array(named).default([]),
			voice_by: z.array(named).default([]),
		})
		.default({ created_by: [], scenario_by: [], illust_by: [], voice_by: [] }),
	image_main: z.object({ url: z.string().nullish() }).default({}),
});

async function parseScrapedWork(response: Response) {
	const result: {
		work_name?: string;
		maker_name?: string;
		category_type: string[];
		main_genre: string[];
		author: string[];
	} = { category_type: [], main_genre: [], author: [] };
	let workName = "";
	let makerName = "";

	await new HTMLRewriter()
		.on("h1#work_name", {
			text: (c) => {
				workName += c.text;
			},
		})
		.on("span.maker_name a", {
			text: (c) => {
				makerName += c.text;
			},
		})
		.on(
			"div.work_genre#category_type a",
			onBufferedText((v) => result.category_type.push(v)),
		)
		.on(
			"div.main_genre a",
			onBufferedText((v) => result.main_genre.push(v)),
		)
		.transform(response)
		.body?.pipeTo(new WritableStream());

	if (workName.trim()) result.work_name = workName.trim();
	if (makerName.trim()) result.maker_name = makerName.trim();
	return result;
}

export const GET = apiRoute(
	"dlsite.maniax.work",
	"Failed to fetch DLsite work",
	async ({ url }) => {
		const code = url.searchParams.get("code")?.trim();
		if (!code) throw new HttpError(400, "Please provide a code parameter");

		const localeParam = url.searchParams.get("locale");
		if (localeParam && !LOCALES.has(localeParam))
			throw new HttpError(400, "Invalid locale parameter");
		const locale = localeParam || "ja_JP";

		const encodedCode = encodeURIComponent(code);
		if (code.startsWith("RJ")) {
			const res = await fetchUpstream(
				`https://www.dlsite.com/maniax/api/=/product.json?workno=${encodedCode}&locale=${locale}`,
			);
			if (!res.ok) throw new HttpError(502, `DLsite API request failed with status ${res.status}`);
			const parsed = z.array(productSchema).safeParse(await res.json().catch(() => null));
			const product = parsed.success ? parsed.data[0] : undefined;
			if (!product) throw new HttpError(502, "DLsite API returned empty or malformed data");

			const { regist_date, genres, editions, creaters, image_main, ...rest } = product;
			const edList = Array.isArray(editions) ? editions : Object.values(editions);
			const names = (list: { name: string }[]) => list.map((item) => item.name);
			const cover = image_main.url ?? "";
			return {
				...rest,
				release_date: regist_date,
				main_genre: names(genres),
				languages: [
					...new Set(edList.flatMap((e) => e.lang.split(",").map((l) => l.trim())).filter(Boolean)),
				],
				created_by: names(creaters.created_by),
				scenario_by: names(creaters.scenario_by),
				illust_by: names(creaters.illust_by),
				voice_by: names(creaters.voice_by),
				cover_url: cover.startsWith("//") ? `https:${cover}` : cover,
			};
		}

		const res = await fetchUpstream(
			`https://www.dlsite.com/maniax/work/=/product_id/${encodedCode}.html/?locale=${locale}`,
		);
		if (!res.ok) throw new HttpError(503, "DLsite scrape shield encountered");
		return parseScrapedWork(res);
	},
);
