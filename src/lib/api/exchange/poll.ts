import { decodeHTML } from "entities/decode";
import { dbAll, dbFirst } from "@/lib/db";

const BOC_URL = "https://www.bankofchina.com/sourcedb/whpj/enindex_1619.html";
const DEFAULT_HISTORY_LIMIT = 30;
/** Must stay in sync with `triggers.crons` in `wrangler.jsonc`. */
export const BOC_POLL_CRON = "*/15 * * * *";

export interface BocRateRow {
	currency: string;
	buyingRate: number | null;
	cashBuyingRate: number | null;
	sellingRate: number | null;
	cashSellingRate: number | null;
	middleRate: number | null;
	pubTime: string;
}

export async function listBocCurrencies(db: D1Database): Promise<string[]> {
	const rows = await dbAll<{ currency: string }>(
		db,
		"SELECT currency FROM boc_rate_history GROUP BY currency ORDER BY currency ASC",
	);
	return rows.map((row) => row.currency);
}

export function queryBocRateHistory(
	db: D1Database,
	currency: string,
	limit = DEFAULT_HISTORY_LIMIT,
): Promise<BocRateRow[]> {
	const pageSize = Math.max(1, Math.min(limit, 1000));
	return dbAll<BocRateRow>(
		db,
		`SELECT currency, pub_time AS pubTime, buying_rate AS buyingRate,
		        cash_buying_rate AS cashBuyingRate, selling_rate AS sellingRate,
		        cash_selling_rate AS cashSellingRate, middle_rate AS middleRate
		 FROM boc_rate_history WHERE currency = ? ORDER BY pub_time DESC LIMIT ?`,
		currency.toUpperCase(),
		pageSize,
	);
}

export async function pollBocRates(env: Env) {
	return recordPublicationRound(env, await fetchBocRates());
}

export async function recordPublicationRound(env: Env, rates: BocRateRow[]) {
	if (rates.length === 0) return { fetched: 0, inserted: 0, alreadyStored: false };

	let watermark: { last_pub_time: string; last_row_count: number } | null = null;
	try {
		watermark = await dbFirst(
			env.DATABASE,
			"SELECT last_pub_time, last_row_count FROM boc_poll_state WHERE id = 1",
		);
	} catch (error) {
		console.warn("[cron:boc] could not read the poll watermark", error);
	}

	if (
		watermark &&
		rates.length <= watermark.last_row_count &&
		rates.every((r) => r.pubTime === watermark.last_pub_time)
	) {
		return { fetched: rates.length, inserted: 0, alreadyStored: true };
	}

	return {
		fetched: rates.length,
		inserted: await storePublicationRound(env, rates),
		alreadyStored: false,
	};
}

export async function fetchBocRates(): Promise<BocRateRow[]> {
	const res = await fetch(BOC_URL);
	if (!res.ok) {
		throw new Error(`Failed to fetch Bank of China rates: ${res.status} ${res.statusText}`);
	}
	return parseBocRates(res);
}

/** Drive state from start tags only (`</td>` and `</tr>` are omitted in BOC's markup). */
export async function parseBocRates(response: Response): Promise<BocRateRow[]> {
	const rows: BocRateRow[] = [];
	let cells: string[] = [];
	let cell: string | null = null;

	const closeCell = () => {
		if (cell !== null) cells.push(cell);
		cell = null;
	};
	const closeRow = () => {
		const row = parseRateCells(cells);
		if (row) rows.push(row);
		cells = [];
	};

	await new HTMLRewriter()
		.on("tr", {
			element() {
				closeCell();
				closeRow();
			},
		})
		.on("td", {
			element() {
				closeCell();
				cell = "";
			},
			text(chunk) {
				if (cell !== null) cell += chunk.text;
			},
		})
		.transform(response)
		.arrayBuffer();
	closeCell();
	closeRow();
	return rows;
}

const toNumber = (value = ""): number | null => {
	const cleaned = decodeHTML(value).trim();
	const num = cleaned ? Number(cleaned) : Number.NaN;
	return Number.isFinite(num) ? num : null;
};

export function parseRateCells(cells: string[]): BocRateRow | null {
	if (cells.length !== 7) return null;
	const currency = decodeHTML(cells[0] ?? "").trim();
	if (!currency || currency === "Currency Name") return null;

	// Drop NBSP outright rather than folding to space to preserve D1 `(currency, pub_time)` PK.
	const pubTime = decodeHTML(cells[6] ?? "")
		.replace(/\u00a0/g, "")
		.trim();
	if (!pubTime) return null;

	return {
		currency,
		buyingRate: toNumber(cells[1]),
		cashBuyingRate: toNumber(cells[2]),
		sellingRate: toNumber(cells[3]),
		cashSellingRate: toNumber(cells[4]),
		middleRate: toNumber(cells[5]),
		pubTime,
	};
}

export async function storePublicationRound(env: Env, rates: BocRateRow[]): Promise<number> {
	const latest = rates.reduce((max, { pubTime }) => (!max || pubTime > max ? pubTime : max), "");
	if (!latest) return 0;

	const inserts = rates.map((r) =>
		env.DATABASE.prepare(
			`INSERT OR IGNORE INTO boc_rate_history
			 (currency, pub_time, buying_rate, cash_buying_rate, selling_rate, cash_selling_rate, middle_rate)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		).bind(
			r.currency,
			r.pubTime,
			r.buyingRate,
			r.cashBuyingRate,
			r.sellingRate,
			r.cashSellingRate,
			r.middleRate,
		),
	);

	// Watermark last in batch; WHERE guard keeps it monotonic while letting fuller reads raise count.
	const advanceWatermark = env.DATABASE.prepare(
		`INSERT INTO boc_poll_state (id, last_pub_time, last_row_count) VALUES (1, ?1, ?2)
		 ON CONFLICT(id) DO UPDATE SET last_pub_time = ?1, last_row_count = ?2
		 WHERE last_pub_time < ?1 OR (last_pub_time = ?1 AND last_row_count < ?2)`,
	).bind(latest, rates.length);

	const results = await env.DATABASE.batch([...inserts, advanceWatermark]);
	return results.slice(0, inserts.length).reduce((sum, res) => sum + (res.meta?.changes ?? 0), 0);
}
