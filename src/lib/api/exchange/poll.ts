import { decodeHTML } from "entities/decode";
import type { BocRateRow } from "@/lib/api/exchange/boc";

const BOC_URL = "https://www.bankofchina.com/sourcedb/whpj/enindex_1619.html";
const HEADER_CELL = "Currency Name";
const CELLS_PER_ROW = 7;

/** Must stay in sync with `triggers.crons` in `wrangler.jsonc`. */
export const BOC_POLL_CRON = "*/15 * * * *";

export interface BocPollResult {
	fetched: number;
	inserted: number;
	alreadyStored: boolean;
}

export interface PollWatermark {
	pubTime: string;
	rowCount: number;
}

export async function pollBocRates(env: Env): Promise<BocPollResult> {
	return recordPublicationRound(env, await fetchBocRates());
}

export async function recordPublicationRound(
	env: Env,
	rates: BocRateRow[],
): Promise<BocPollResult> {
	if (rates.length === 0) return { fetched: 0, inserted: 0, alreadyStored: false };

	const watermark = await readPollWatermark(env);
	if (isPublicationRoundStored(rates, watermark)) {
		return { fetched: rates.length, inserted: 0, alreadyStored: true };
	}

	const inserted = await storePublicationRound(env, rates);
	return { fetched: rates.length, inserted, alreadyStored: false };
}

export function latestPublicationTime(rates: BocRateRow[]): string | null {
	return rates.reduce<string | null>(
		(latest, { pubTime }) => (latest === null || pubTime > latest ? pubTime : latest),
		null,
	);
}

/**
 * True only when every row matches the watermark's `pubTime` and the page does
 * not hold more rows than we stored, so partially parsed or lagging rounds re-write.
 */
export function isPublicationRoundStored(
	rates: BocRateRow[],
	watermark: PollWatermark | null,
): boolean {
	if (watermark === null || rates.length === 0) return false;
	if (rates.length > watermark.rowCount) return false;
	return rates.every((rate) => rate.pubTime === watermark.pubTime);
}

async function readPollWatermark(env: Env): Promise<PollWatermark | null> {
	try {
		const row = await env.DATABASE.prepare(
			"SELECT last_pub_time, last_row_count FROM boc_poll_state WHERE id = 1",
		).first<{ last_pub_time: string; last_row_count: number }>();
		return row ? { pubTime: row.last_pub_time, rowCount: row.last_row_count } : null;
	} catch (error) {
		console.warn("[cron:boc] could not read the poll watermark", error);
		return null;
	}
}

export async function fetchBocRates(): Promise<BocRateRow[]> {
	const response = await fetch(BOC_URL);
	if (!response.ok) {
		throw new Error(
			`Failed to fetch Bank of China rates: ${response.status} ${response.statusText}`,
		);
	}
	return parseBocRates(response);
}

/**
 * Drive state from start tags only: `</td>` and `</tr>` are optional in HTML
 * and omitted in BOC's markup, so a new `<td>` closes the previous cell and a
 * new `<tr>` closes the previous row.
 */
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

	const rewriter = new HTMLRewriter()
		.on("tr", {
			element() {
				closeCell();
				closeRow();
			},
		})
		// A `td` text handler fires for its whole subtree (e.g. `<td><font>7.09</font></td>`).
		.on("td", {
			element() {
				closeCell();
				cell = "";
			},
			text(chunk) {
				if (cell !== null) cell += chunk.text;
			},
		});

	await rewriter.transform(response).arrayBuffer();
	closeCell();
	closeRow();
	return rows;
}

export function parseRateCells(cells: string[]): BocRateRow | null {
	if (cells.length !== CELLS_PER_ROW) return null;

	const currency = cleanText(cells[0] ?? "");
	if (!currency || currency === HEADER_CELL) return null;

	// Drop NBSP outright rather than folding to space so `pub_time` stays
	// byte-for-byte compatible with existing primary-key rows in D1.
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
	const latest = latestPublicationTime(rates);
	if (latest === null) return 0;

	const inserts = rates.map((rate) =>
		env.DATABASE.prepare(
			`INSERT OR IGNORE INTO boc_rate_history
			 (currency, pub_time, buying_rate, cash_buying_rate, selling_rate, cash_selling_rate, middle_rate)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		).bind(
			rate.currency,
			rate.pubTime,
			rate.buyingRate,
			rate.cashBuyingRate,
			rate.sellingRate,
			rate.cashSellingRate,
			rate.middleRate,
		),
	);

	// Keep watermark last in the D1 batch transaction; the WHERE guard keeps it
	// monotonic while still letting a fuller read of the same round raise the count.
	const advanceWatermark = env.DATABASE.prepare(
		`INSERT INTO boc_poll_state (id, last_pub_time, last_row_count) VALUES (1, ?1, ?2)
		 ON CONFLICT(id) DO UPDATE SET last_pub_time = ?1, last_row_count = ?2
		 WHERE last_pub_time < ?1 OR (last_pub_time = ?1 AND last_row_count < ?2)`,
	).bind(latest, rates.length);

	const results = await env.DATABASE.batch([...inserts, advanceWatermark]);
	return results
		.slice(0, inserts.length)
		.reduce((sum, result) => sum + (result.meta?.changes ?? 0), 0);
}

// HTMLRewriter yields raw source text with undecoded HTML entities.
function cleanText(value: string): string {
	return decodeHTML(value).trim();
}

function toNumber(value: string | undefined): number | null {
	const cleaned = cleanText(value ?? "");
	if (!cleaned) return null;
	const num = Number(cleaned);
	return Number.isFinite(num) ? num : null;
}
