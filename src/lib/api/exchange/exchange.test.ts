import { describe, expect, it } from "vitest";
import {
	type BocRateRow,
	listBocCurrencies,
	parseRateCells,
	queryBocRateHistory,
	recordPublicationRound,
	storePublicationRound,
} from "@/lib/api/exchange/poll";
import { fakeD1Env } from "@/lib/testing/fake-d1";

const PUB_TIME = "2026/07/26 10:30:11";
const EARLIER = "2026/07/26 05:30:02";

const rate = (
	currency: string,
	pubTime: string,
	overrides: Partial<BocRateRow> = {},
): BocRateRow => ({
	currency,
	buyingRate: 708.51,
	cashBuyingRate: 702.72,
	sellingRate: 711.44,
	cashSellingRate: 711.44,
	middleRate: 709.5,
	pubTime,
	...overrides,
});

describe("parseRateCells", () => {
	const cellTime = "2026/07/26 00:00:05&nbsp;";
	const usd = ["USD", "708.51", "702.72", "711.44", "711.44", "709.5", cellTime];

	it("parses valid cells, decodes entities, preserves NBSP stripping, and maps invalid numbers to null", () => {
		expect(parseRateCells(usd)).toEqual(rate("USD", "2026/07/26 00:00:05"));
		// `pub_time` is half the D1 primary key: NBSP must be dropped, not folded to space.
		expect(parseRateCells([...usd.slice(0, 6), "2026/07/26&nbsp;00:00:05"])?.pubTime).toBe(
			"2026/07/2600:00:05",
		);
		expect(
			parseRateCells([
				"&#85;&#x53;D&#160;",
				"708.51",
				"&#xA0;",
				"711.44",
				"711.44",
				"n/a",
				"2026/07/26 00:00:05&#160;&#xA0;",
			]),
		).toEqual(rate("USD", "2026/07/26 00:00:05", { cashBuyingRate: null, middleRate: null }));
		expect(parseRateCells(["HKD", "90.9", "", "91.3", "91.3", "&nbsp;", cellTime])).toMatchObject({
			cashBuyingRate: null,
			middleRate: null,
		});
	});

	it("rejects header rows, wrong widths, and missing currency or pub_time", () => {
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
		expect(parseRateCells(["USD", "708.51"])).toBeNull();
		expect(parseRateCells([...usd, "extra"])).toBeNull();
		expect(parseRateCells(["", "1", "2", "3", "4", "5", cellTime])).toBeNull();
		expect(parseRateCells(["USD", "1", "2", "3", "4", "5", "&nbsp;"])).toBeNull();
	});
});

describe("queryBocRateHistory & listBocCurrencies", () => {
	it("issues one SQL-aliased query without count(*), ordered newest first, upper-cased, with clamped limit", async () => {
		const fake = fakeD1Env();
		await storePublicationRound(fake.env, [
			rate("USD", "2026/07/26 08:00:00", { buyingRate: 707.1, cashBuyingRate: null }),
			rate("USD", "2026/07/26 10:30:11"),
			rate("USD", "2026/07/26 09:15:00", { buyingRate: 708.0 }),
			rate("HKD", "2026/07/26 10:30:11", { buyingRate: 90.9 }),
		]);
		fake.clearExecuted();

		const usdRows = await queryBocRateHistory(fake.db, "usd");
		expect(fake.executed).toHaveLength(1);
		expect(fake.executed[0]?.sql).not.toMatch(/count\s*\(/i);
		expect(usdRows.map((r) => r.pubTime)).toEqual([
			"2026/07/26 10:30:11",
			"2026/07/26 09:15:00",
			"2026/07/26 08:00:00",
		]);
		expect(usdRows[0]).toEqual(rate("USD", "2026/07/26 10:30:11"));
		expect(usdRows[2]?.cashBuyingRate).toBeNull();

		expect(await listBocCurrencies(fake.db)).toEqual(["HKD", "USD"]);
		expect((await queryBocRateHistory(fake.db, "hkd")).map((r) => r.buyingRate)).toEqual([90.9]);
		expect((await queryBocRateHistory(fake.db, "USD", 2)).map((r) => r.pubTime)).toEqual([
			"2026/07/26 10:30:11",
			"2026/07/26 09:15:00",
		]);

		fake.clearExecuted();
		await queryBocRateHistory(fake.db, "USD", 100_000);
		expect(fake.executed[0]?.params).toEqual(["USD", 1000]);

		fake.clearExecuted();
		expect(await queryBocRateHistory(fake.db, "USD", 0)).toHaveLength(1);
		expect(fake.executed[0]?.params).toEqual(["USD", 1]);
	});
});

describe("recordPublicationRound", () => {
	const page = [rate("USD", PUB_TIME), rate("EUR", PUB_TIME)];
	const watermark = (db: ReturnType<typeof fakeD1Env>) => ({
		...(db.sqlite
			.prepare("SELECT last_pub_time, last_row_count FROM boc_poll_state WHERE id = 1")
			.get() as Record<string, unknown>),
	});
	const countRates = (db: ReturnType<typeof fakeD1Env>) =>
		(db.sqlite.prepare("SELECT COUNT(*) AS count FROM boc_rate_history").get() as { count: number })
			.count;

	it("stores first round, skips repeat with zero writes, and advances on newer round", async () => {
		const db = fakeD1Env();
		expect(
			await recordPublicationRound(db.env, [rate("USD", EARLIER), rate("EUR", EARLIER)]),
		).toEqual({ fetched: 2, inserted: 2, alreadyStored: false });
		expect(watermark(db)).toEqual({ last_pub_time: EARLIER, last_row_count: 2 });

		db.clearExecuted();
		expect(
			await recordPublicationRound(db.env, [rate("USD", EARLIER), rate("EUR", EARLIER)]),
		).toEqual({ fetched: 2, inserted: 0, alreadyStored: true });
		expect(db.writes()).toEqual([]);
		expect(db.executed).toHaveLength(1);

		expect(await recordPublicationRound(db.env, page)).toEqual({
			fetched: 2,
			inserted: 2,
			alreadyStored: false,
		});
		expect(countRates(db)).toBe(4);
		expect(watermark(db)).toEqual({ last_pub_time: PUB_TIME, last_row_count: 2 });
	});

	it("recovers partial rounds, writes lagging currencies, keeps watermark monotonic, and skips empty pages", async () => {
		const db = fakeD1Env();
		await recordPublicationRound(db.env, [rate("USD", PUB_TIME)]);
		expect(await recordPublicationRound(db.env, page)).toEqual({
			fetched: 2,
			inserted: 1,
			alreadyStored: false,
		});
		expect(watermark(db)).toEqual({ last_pub_time: PUB_TIME, last_row_count: 2 });

		// A single lagging currency must fail the skip check and be inserted.
		expect(await recordPublicationRound(db.env, [...page, rate("THB", EARLIER)])).toEqual({
			fetched: 3,
			inserted: 1,
			alreadyStored: false,
		});

		// Stale pages or smaller partial re-reads must not rewind watermark.
		await storePublicationRound(db.env, [
			rate("USD", EARLIER),
			rate("EUR", EARLIER),
			rate("HKD", EARLIER),
			rate("JPY", EARLIER),
		]);
		expect(watermark(db)).toEqual({ last_pub_time: PUB_TIME, last_row_count: 3 });

		await storePublicationRound(db.env, [rate("USD", PUB_TIME)]);
		expect(watermark(db)).toEqual({ last_pub_time: PUB_TIME, last_row_count: 3 });

		db.clearExecuted();
		expect(await recordPublicationRound(db.env, [])).toEqual({
			fetched: 0,
			inserted: 0,
			alreadyStored: false,
		});
		expect(db.executed).toEqual([]);
	});
});
