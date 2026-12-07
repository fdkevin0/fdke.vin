import { z } from "zod";
import { HttpError } from "@/lib/api/http";

const UPSTREAM_TIMEOUT_MS = 10_000;

type DlsiteLocale = "ja_JP" | "zh_CN" | "zh_TW" | "en_US";

interface DlsiteCreator {
	name: string;
}

const dlsiteEditionSchema = z.object({ lang: z.string() });
const dlsiteCreatorSchema = z.object({ name: z.string() });

/**
 * DLsite's `product.json` carries far more than we read, and individual works
 * omit fields (no series, no voice cast, …). Validate the identity fields,
 * default everything else so a sparse work degrades gracefully instead of
 * crashing the later `.map`/iteration, and let `z.object` drop unknown keys.
 */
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
	genres: z.array(z.object({ name: z.string() })).default([]),
	editions: z
		.union([z.array(dlsiteEditionSchema), z.record(z.string(), dlsiteEditionSchema)])
		.default([]),
	creaters: z
		.object({
			created_by: z.array(dlsiteCreatorSchema).default([]),
			scenario_by: z.array(dlsiteCreatorSchema).default([]),
			illust_by: z.array(dlsiteCreatorSchema).default([]),
			voice_by: z.array(dlsiteCreatorSchema).default([]),
		})
		.default({ created_by: [], scenario_by: [], illust_by: [], voice_by: [] }),
	image_main: z.object({ url: z.string().nullish() }).default({}),
});

type DlsiteProductInfo = z.output<typeof dlsiteProductInfoSchema>;

export interface DlsiteWorkInfo {
	workno: string;
	work_name: string;
	maker_id: string;
	maker_name: string;
	maker_name_en: string;
	series_id: string;
	series_name: string;
	age_category: number;
	age_category_string: string;
	created_by: string[];
	scenario_by: string[];
	illust_by: string[];
	voice_by: string[];
	release_date: string;
	update_date: string;
	main_genre: string[];
	languages: string[];
	cover_url: string;
}

export interface DlsiteScrapedWorkInfo {
	work_name?: string;
	maker_name?: string;
	category_type: string[];
	main_genre: string[];
	author: string[];
}

export function parseDlsiteLocale(locale: string | null): DlsiteLocale | undefined {
	if (!locale) {
		return undefined;
	}

	if (locale === "ja_JP" || locale === "zh_CN" || locale === "zh_TW" || locale === "en_US") {
		return locale;
	}

	return undefined;
}

export async function getDlsiteWorkInfo(code: string, locale?: DlsiteLocale) {
	const dlsite = new DLsiteClient(code, locale);

	if (code.startsWith("RJ")) {
		const product = await dlsite.fetchManiaxApi(code);
		return toManiaxWorkInfo(product);
	}

	const response = await dlsite.fetchProductPage();
	if (!response.ok) {
		throw new HttpError(503, "DLsite scrape shield encountered");
	}

	return dlsite.parseProductWork(response);
}

function toManiaxWorkInfo(info: DlsiteProductInfo): DlsiteWorkInfo {
	const editions = Array.isArray(info.editions) ? info.editions : Object.values(info.editions);
	const languages = new Set<string>();

	for (const edition of editions) {
		for (const lang of edition.lang.split(",")) {
			const value = lang.trim();
			if (value) {
				languages.add(value);
			}
		}
	}

	const mapCreators = (creators: DlsiteCreator[]) => creators.map((creator) => creator.name);
	const coverUrl = info.image_main.url ?? "";

	return {
		workno: info.workno,
		work_name: info.work_name,
		maker_id: info.maker_id,
		maker_name: info.maker_name,
		maker_name_en: info.maker_name_en,
		series_id: info.series_id,
		series_name: info.series_name,
		age_category: info.age_category,
		age_category_string: info.age_category_string,
		release_date: info.regist_date,
		update_date: info.update_date,
		main_genre: info.genres.map((genre) => genre.name),
		languages: Array.from(languages),
		created_by: mapCreators(info.creaters.created_by),
		scenario_by: mapCreators(info.creaters.scenario_by),
		illust_by: mapCreators(info.creaters.illust_by),
		voice_by: mapCreators(info.creaters.voice_by),
		cover_url: coverUrl.startsWith("//") ? `https:${coverUrl}` : coverUrl,
	};
}

class DLsiteClient {
	private readonly locale: DlsiteLocale;
	private readonly url: string;

	constructor(code: string, locale?: DlsiteLocale) {
		if (!code) {
			throw new Error("DLsite code is required");
		}

		this.locale = locale ?? "ja_JP";
		this.url = `https://www.dlsite.com/maniax/work/=/product_id/${code}.html/?locale=${this.locale}`;
	}

	async fetchManiaxApi(code: string): Promise<DlsiteProductInfo> {
		if (!code.startsWith("RJ")) {
			throw new Error("Invalid code format: must start with RJ for Maniax works");
		}

		const response = await fetch(
			`https://www.dlsite.com/maniax/api/=/product.json?workno=${code}&locale=${this.locale}`,
			{
				headers: {
					"User-Agent": USER_AGENT,
				},
				signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
			},
		);

		if (!response.ok) {
			throw new HttpError(502, `DLsite API request failed with status ${response.status}`);
		}

		const data = z
			.array(dlsiteProductInfoSchema)
			.safeParse(await response.json().catch(() => null));
		const firstProduct = data.success ? data.data[0] : undefined;
		if (!firstProduct) {
			throw new HttpError(502, "DLsite API returned empty or malformed data");
		}

		return firstProduct;
	}

	async fetchProductPage() {
		return fetch(this.url, {
			headers: {
				"User-Agent": USER_AGENT,
			},
			signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
		});
	}

	async parseProductWork(response: Response): Promise<DlsiteScrapedWorkInfo> {
		const result: DlsiteScrapedWorkInfo = {
			category_type: [],
			main_genre: [],
			author: [],
		};

		let workName = "";
		let makerName = "";
		let categoryBuffer = "";
		let genreBuffer = "";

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
			.on("div.work_genre#category_type a", {
				element() {
					categoryBuffer = "";
				},
				text(chunk) {
					categoryBuffer += chunk.text;
					if (chunk.lastInTextNode) {
						const value = categoryBuffer.trim();
						categoryBuffer = "";
						if (value) {
							result.category_type.push(value);
						}
					}
				},
			})
			.on("div.main_genre a", {
				element() {
					genreBuffer = "";
				},
				text(chunk) {
					genreBuffer += chunk.text;
					if (chunk.lastInTextNode) {
						const value = genreBuffer.trim();
						genreBuffer = "";
						if (value) {
							result.main_genre.push(value);
						}
					}
				},
			})
			.transform(response);

		if (transformed.body) {
			await transformed.body.pipeTo(new WritableStream());
		}

		const trimmedWorkName = workName.trim();
		if (trimmedWorkName) result.work_name = trimmedWorkName;
		const trimmedMakerName = makerName.trim();
		if (trimmedMakerName) result.maker_name = trimmedMakerName;

		return result;
	}
}

const USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";
