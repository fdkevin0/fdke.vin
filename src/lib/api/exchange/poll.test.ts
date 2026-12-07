import { describe, expect, it } from "vitest";
import type { BocRateRow } from "@/lib/api/exchange/boc";
import {
	isPublicationRoundStored,
	latestPublicationTime,
	parseRateCells,
	recordPublicationRound,
	storePublicationRound,
} from "@/lib/api/exchange/poll";
import { fakeD1Env } from "@/lib/testing/fake-d1";

/**
 * Covers the pure half of the BOC poller (raw table cells to a rate row) and the
 * real SQL write/watermark path against in-memory SQLite. The streaming half
 * (`parseBocRates`) needs the Workers `HTMLRewriter` global.
 */
describe("parseRateCells", () => {
	const PUB_TIME_CELL = "2026/07/26 00:00:05&nbsp;";
	const usd = ["USD", "708.51", "702.72", "711.44", "711.44", "709.5", PUB_TIME_CELL];

	it("maps the seven cells onto a rate row", () => {
		expect(parseRateCells(usd)).toEqual({
			currency: "USD",
			buyingRate: 708.51,
			cashBuyingRate: 702.72,
			sellingRate: 711.44,
			cashSellingRate: 711.44,
			middleRate: 709.5,
			pubTime: "2026/07/26 00:00:05",
		});
	});

	it("drops a non-breaking space rather than folding it to a space", () => {
		// `pub_time` is half the primary key, so it has to stay byte-for-byte what the
		// previous cheerio-based poller wrote for the rows already in D1.
		const row = parseRateCells([...usd.slice(0, 6), "2026/07/26&nbsp;00:00:05"]);
		expect(row?.pubTime).toBe("2026/07/2600:00:05");
	});

	it("decodes decimal and hexadecimal numeric HTML entities", () => {
		const row = parseRateCells([
			"&#85;&#x53;D&#160;",
			"708.51",
			"&#xA0;",
			"711.44",
			"711.44",
			"709.5",
			"2026/07/26 00:00:05&#160;&#xA0;",
		]);
		expect(row).toEqual({
			currency: "USD",
			buyingRate: 708.51,
			cashBuyingRate: null,
			sellingRate: 711.44,
			cashSellingRate: 711.44,
			middleRate: 709.5,
			pubTime: "2026/07/26 00:00:05",
		});
	});

	it("stores a blank rate cell as null rather than 0", () => {
		const row = parseRateCells(["HKD", "90.9", "", "91.3", "91.3", "&nbsp;", PUB_TIME_CELL]);
		expect(row?.cashBuyingRate).toBeNull();
		expect(row?.middleRate).toBeNull();
	});

	it("stores an unparseable rate cell as null", () => {
		const row = parseRateCells(["EUR", "n/a", "1", "2", "3", "4", PUB_TIME_CELL]);
		expect(row?.buyingRate).toBeNull();
	});

	it("skips the header row", () => {
		expect(
			parseRateCells([
				"Currency Name",
				"Buying Rate",
				"Cash Buying Rate",
				"Selling Rate",
				"Cash Selling Rate",
				"Middle Rate",
				"Pub Time",
			]),
		).toBeNull();
	});

	it("skips rows that are not seven cells wide", () => {
		expect(parseRateCells(["USD", "708.51"])).toBeNull();
		expect(parseRateCells([...usd, "extra"])).toBeNull();
	});

	it("skips a row with no currency or no publication time", () => {
		expect(parseRateCells(["", "1", "2", "3", "4", "5", PUB_TIME_CELL])).toBeNull();
		expect(parseRateCells(["USD", "1", "2", "3", "4", "5", "&nbsp;"])).toBeNull();
	});
});

/** A parsed rate row; only `currency` and `pubTime` matter to the watermark. */
function rate(currency: string, pubTime: string): BocRateRow {
	return {
		currency,
		buyingRate: 1,
		cashBuyingRate: 1,
		sellingRate: 1,
		cashSellingRate: 1,
		middleRate: 1,
		pubTime,
	};
}

describe("latestPublicationTime", () => {
	it("returns the newest publication time on the page", () => {
		// The strings are zero-padded, so lexicographic order is chronological order.
		expect(
			latestPublicationTime([
				rate("USD", "2026/07/26 00:00:05"),
				rate("EUR", "2026/07/26 10:30:11"),
				rate("HKD", "2026/07/26 05:30:02"),
			]),
		).toBe("2026/07/26 10:30:11");
	});

	it("returns null for an empty page", () => {
		expect(latestPublicationTime([])).toBeNull();
	});
});

describe("isPublicationRoundStored", () => {
	const PUB_TIME = "2026/07/26 10:30:11";
	const page = [rate("USD", PUB_TIME), rate("EUR", PUB_TIME)];

	it("is true when the page is exactly the round the watermark recorded", () => {
		expect(isPublicationRoundStored(page, { pubTime: PUB_TIME, rowCount: 2 })).toBe(true);
	});

	it("is false when the page has advanced past the watermark", () => {
		expect(isPublicationRoundStored(page, { pubTime: "2026/07/26 05:30:02", rowCount: 2 })).toBe(
			false,
		);
	});

	it("is false when the page holds more rows than we managed to store", () => {
		// The guard that keeps a partially parsed round recoverable: the watermark
		// advanced over 1 row, so a later poll seeing all 2 must still write.
		expect(isPublicationRoundStored(page, { pubTime: PUB_TIME, rowCount: 1 })).toBe(false);
	});

	it("is false when a single currency lags behind the watermark", () => {
		// BOC advances every currency together, so this should not happen — but a
		// lagging row must still be written rather than silently dropped.
		const mixed = [...page, rate("THB", "2026/07/26 05:30:02")];
		expect(isPublicationRoundStored(mixed, { pubTime: PUB_TIME, rowCount: 3 })).toBe(false);
	});

	it("is false when there is no watermark yet", () => {
		expect(isPublicationRoundStored(page, null)).toBe(false);
	});

	it("is false for an empty page, so nothing is mistaken for stored", () => {
		expect(isPublicationRoundStored([], { pubTime: PUB_TIME, rowCount: 2 })).toBe(false);
	});
});

describe("recordPublicationRound", () => {
	const EARLIER = "2026/07/26 05:30:02";
	const PUB_TIME = "2026/07/26 10:30:11";
	const page = [rate("USD", PUB_TIME), rate("EUR", PUB_TIME)];

	const readWatermark = (db: ReturnType<typeof fakeD1Env>) =>
		db.sqlite
			.prepare("SELECT last_pub_time, last_row_count FROM boc_poll_state WHERE id = 1")
			.get();

	const countRates = (db: ReturnType<typeof fakeD1Env>) =>
		(db.sqlite.prepare("SELECT COUNT(*) AS count FROM boc_rate_history").get() as { count: number })
			.count;

	it("inserts everything and writes the watermark on the first poll", async () => {
		const db = fakeD1Env();
		const result = await recordPublicationRound(db.env, page);

		expect(result).toEqual({ fetched: 2, inserted: 2, alreadyStored: false });
		expect(countRates(db)).toBe(2);
		expect({ ...readWatermark(db) }).toEqual({ last_pub_time: PUB_TIME, last_row_count: 2 });
	});

	it("issues exactly one statement, and no writes, for a round we already stored", async () => {
		const db = fakeD1Env();
		await recordPublicationRound(db.env, page);
		db.clearExecuted();

		const result = await recordPublicationRound(db.env, page);

		expect(result).toEqual({ fetched: 2, inserted: 0, alreadyStored: true });
		expect(db.writes()).toEqual([]);
		expect(db.executed).toHaveLength(1);
		expect(db.executed[0]?.sql).toContain("SELECT last_pub_time");
	});

	it("inserts the rows and advances the watermark when the round is new", async () => {
		const db = fakeD1Env();
		await recordPublicationRound(db.env, [rate("USD", EARLIER), rate("EUR", EARLIER)]);
		db.clearExecuted();

		const result = await recordPublicationRound(db.env, page);

		expect(result).toEqual({ fetched: 2, inserted: 2, alreadyStored: false });
		expect(countRates(db)).toBe(4);
		expect({ ...readWatermark(db) }).toEqual({ last_pub_time: PUB_TIME, last_row_count: 2 });
	});

	it("re-writes a round the watermark only partly covers, ignoring already-stored rows", async () => {
		// A round stored with one of its two currencies must not be skipped once the
		// full page parses; INSERT OR IGNORE inserts only the missing currency and
		// ON CONFLICT advances last_row_count from 1 to 2.
		const db = fakeD1Env();
		await recordPublicationRound(db.env, [rate("USD", PUB_TIME)]);
		db.clearExecuted();

		const result = await recordPublicationRound(db.env, page);

		expect(result).toEqual({ fetched: 2, inserted: 1, alreadyStored: false });
		expect(countRates(db)).toBe(2);
		expect({ ...readWatermark(db) }).toEqual({ last_pub_time: PUB_TIME, last_row_count: 2 });
	});

	it("keeps the watermark monotonic when a stale page or smaller count is stored", async () => {
		const db = fakeD1Env();
		await recordPublicationRound(db.env, page);

		// A stale page with more rows must not rewind last_pub_time.
		await storePublicationRound(db.env, [
			rate("USD", EARLIER),
			rate("EUR", EARLIER),
			rate("HKD", EARLIER),
		]);
		expect({ ...readWatermark(db) }).toEqual({ last_pub_time: PUB_TIME, last_row_count: 2 });

		// A partial re-read of the current round must not lower last_row_count.
		await storePublicationRound(db.env, [rate("USD", PUB_TIME)]);
		expect({ ...readWatermark(db) }).toEqual({ last_pub_time: PUB_TIME, last_row_count: 2 });
	});

	it("touches the database at all only when there are rows to consider", async () => {
		const db = fakeD1Env();
		await recordPublicationRound(db.env, page);
		db.clearExecuted();

		const result = await recordPublicationRound(db.env, []);

		expect(result).toEqual({ fetched: 0, inserted: 0, alreadyStored: false });
		expect(db.executed).toEqual([]);
	});
});
