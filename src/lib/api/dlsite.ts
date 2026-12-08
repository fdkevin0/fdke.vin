import { z } from "zod";
import { HttpError } from "@/lib/api/http";

const UPSTREAM_TIMEOUT_MS = 10_000;
const USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";

const dlsiteLocaleSchema = z.enum(["ja_JP", "zh_CN", "zh_TW", "en_US"]);
type DlsiteLocale = z.infer<typeof dlsiteLocaleSchema>;

const namedSchema = z.object({ name: z.string() });
const editionSchema = z.object({ lang: z.string() });

// Sparse works omit optional metadata (series, voice cast, etc.); default them
// so downstream mapping never crashes, while z.object drops unknown keys.
const dlsiteProductInfoSchema = z.object({
	workno: z.string(),
	work_name: z.string(),
	maker_id: z.string().default(""),
	maker_name: z.string().default(""),
	maker_name_en: z.string().default(""),
	series_id: z.string().default(""),
	series_name: z.string().default(""),
	age_category: z.number().default(0),
	age_category_string: z.string().default(""),
	regist_date: z.string().default(""),
	update_date: z.string().default(""),
	genres: z.array(namedSchema).default([]),
	editions: z.union([z.array(editionSchema), z.record(z.string(), editionSchema)]).default([]),
	creaters: z
		.object({
			created_by: z.array(namedSchema).default([]),
			scenario_by: z.array(namedSchema).default([]),
			illust_by: z.array(namedSchema).default([]),
			voice_by: z.array(namedSchema).default([]),
		})
		.default({ created_by: [], scenario_by: [], illust_by: [], voice_by: [] }),
	image_main: z.object({ url: z.string().nullish() }).default({}),
});

export type DlsiteWorkInfo = ReturnType<typeof toManiaxWorkInfo>;

export interface DlsiteScrapedWorkInfo {
	work_name?: string;
	maker_name?: string;
	category_type: string[];
	main_genre: string[];
	author: string[];
}

export function fetchUpstream(url: string, headers?: Record<string, string>): Promise<Response> {
	return fetch(url, {
		headers: { ...headers, "User-Agent": USER_AGENT },
		signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
	});
}

/** Reassemble text chunks split across streaming HTMLRewriter boundaries. */
export function onBufferedText(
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

export function parseDlsiteLocale(locale: string | null): DlsiteLocale | undefined {
	const parsed = dlsiteLocaleSchema.safeParse(locale);
	return parsed.success ? parsed.data : undefined;
}

export async function getDlsiteWorkInfo(code: string, locale: DlsiteLocale = "ja_JP") {
	if (!code) throw new Error("DLsite code is required");

	if (code.startsWith("RJ")) {
		const response = await fetchUpstream(
			`https://www.dlsite.com/maniax/api/=/product.json?workno=${code}&locale=${locale}`,
		);
		if (!response.ok) {
			throw new HttpError(502, `DLsite API request failed with status ${response.status}`);
		}
		const parsed = z
			.array(dlsiteProductInfoSchema)
			.safeParse(await response.json().catch(() => null));
		const product = parsed.success ? parsed.data[0] : undefined;
		if (!product) throw new HttpError(502, "DLsite API returned empty or malformed data");
		return toManiaxWorkInfo(product);
	}

	const response = await fetchUpstream(
		`https://www.dlsite.com/maniax/work/=/product_id/${code}.html/?locale=${locale}`,
	);
	if (!response.ok) throw new HttpError(503, "DLsite scrape shield encountered");
	return parseProductWork(response);
}

function toManiaxWorkInfo({
	regist_date,
	genres,
	editions,
	creaters,
	image_main,
	...rest
}: z.output<typeof dlsiteProductInfoSchema>) {
	const editionList = Array.isArray(editions) ? editions : Object.values(editions);
	const languages = [
		...new Set(editionList.flatMap((e) => e.lang.split(",").map((l) => l.trim())).filter(Boolean)),
	];
	const names = (list: { name: string }[]) => list.map((item) => item.name);
	const coverUrl = image_main.url ?? "";

	return {
		...rest,
		release_date: regist_date,
		main_genre: names(genres),
		languages,
		created_by: names(creaters.created_by),
		scenario_by: names(creaters.scenario_by),
		illust_by: names(creaters.illust_by),
		voice_by: names(creaters.voice_by),
		cover_url: coverUrl.startsWith("//") ? `https:${coverUrl}` : coverUrl,
	};
}

async function parseProductWork(response: Response): Promise<DlsiteScrapedWorkInfo> {
	const result: DlsiteScrapedWorkInfo = { category_type: [], main_genre: [], author: [] };
	let workName = "";
	let makerName = "";

	const transformed = new HTMLRewriter()
		.on("h1#work_name", {
			text(chunk) {
				workName += chunk.text;
			},
		})
		.on("span.maker_name a", {
			text(chunk) {
				makerName += chunk.text;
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
		.transform(response);

	await transformed.body?.pipeTo(new WritableStream());

	if (workName.trim()) result.work_name = workName.trim();
	if (makerName.trim()) result.maker_name = makerName.trim();
	return result;
}
