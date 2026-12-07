import { describe, expect, it } from "vitest";
import { type BocRateRow, queryBocRateHistoryFrom } from "@/lib/api/exchange/boc";
import { fakeD1 } from "@/lib/testing/fake-d1";

/**
 * Covers the SQL half of the rate-history read against the real `boc_rate_history`
 * schema in in-memory SQLite. `queryBocRateHistory` resolves the D1 binding through
 * `cloudflare:workers`, which this node-based vitest run cannot import, so the query
 * itself takes the database as an argument.
 */

function seedRate(
	db: ReturnType<typeof fakeD1>,
	row: Partial<BocRateRow> & { currency: string; pubTime: string },
) {
	const full: BocRateRow = {
		buyingRate: 708.51,
		cashBuyingRate: 702.72,
		sellingRate: 711.44,
		cashSellingRate: 711.44,
		middleRate: 709.5,
		...row,
	};
	db.sqlite
		.prepare(
			`INSERT INTO boc_rate_history
			 (currency, pub_time, buying_rate, cash_buying_rate, selling_rate, cash_selling_rate, middle_rate)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			full.currency,
			full.pubTime,
			full.buyingRate,
			full.cashBuyingRate,
			full.sellingRate,
			full.cashSellingRate,
			full.middleRate,
		);
}

describe("queryBocRateHistoryFrom", () => {
	it("issues one statement, and never a count(*)", async () => {
		const fake = fakeD1();
		seedRate(fake, { currency: "USD", pubTime: "2026/07/26 10:30:11" });
		seedRate(fake, { currency: "USD", pubTime: "2026/07/26 11:30:11" });

		await queryBocRateHistoryFrom(fake.db, "usd");

		expect(fake.executed).toHaveLength(1);
		expect(fake.executed[0]?.sql).not.toMatch(/count\s*\(/i);
	});

	it("returns the SQL-aliased API shape ordered newest first", async () => {
		const fake = fakeD1();
		seedRate(fake, {
			currency: "USD",
			pubTime: "2026/07/26 08:00:00",
			buyingRate: 707.1,
			cashBuyingRate: null,
		});
		seedRate(fake, {
			currency: "USD",
			pubTime: "2026/07/26 10:30:11",
			buyingRate: 708.51,
			cashBuyingRate: 702.72,
			sellingRate: 711.44,
			cashSellingRate: 711.44,
			middleRate: 709.5,
		});
		seedRate(fake, { currency: "USD", pubTime: "2026/07/26 09:15:00", buyingRate: 708.0 });

		const result = await queryBocRateHistoryFrom(fake.db, "USD");

		expect(result.map((row) => row.pubTime)).toEqual([
			"2026/07/26 10:30:11",
			"2026/07/26 09:15:00",
			"2026/07/26 08:00:00",
		]);
		expect(result[0]).toEqual({
			currency: "USD",
			buyingRate: 708.51,
			cashBuyingRate: 702.72,
			sellingRate: 711.44,
			cashSellingRate: 711.44,
			middleRate: 709.5,
			pubTime: "2026/07/26 10:30:11",
		});
		expect(result[2]?.cashBuyingRate).toBeNull();
	});

	it("filters by upper-cased currency and excludes other currencies", async () => {
		const fake = fakeD1();
		seedRate(fake, { currency: "USD", pubTime: "2026/07/26 10:30:11" });
		seedRate(fake, { currency: "HKD", pubTime: "2026/07/26 10:30:11", buyingRate: 90.9 });

		const result = await queryBocRateHistoryFrom(fake.db, "hkd");

		expect(result).toHaveLength(1);
		expect(result[0]?.currency).toBe("HKD");
		expect(result[0]?.buyingRate).toBe(90.9);
	});

	it("enforces the requested limit and clamps out-of-range limits", async () => {
		const fake = fakeD1();
		seedRate(fake, { currency: "USD", pubTime: "2026/07/26 08:00:00" });
		seedRate(fake, { currency: "USD", pubTime: "2026/07/26 09:00:00" });
		seedRate(fake, { currency: "USD", pubTime: "2026/07/26 10:00:00" });

		const limited = await queryBocRateHistoryFrom(fake.db, "USD", 2);
		expect(limited.map((row) => row.pubTime)).toEqual([
			"2026/07/26 10:00:00",
			"2026/07/26 09:00:00",
		]);

		fake.clearExecuted();
		await queryBocRateHistoryFrom(fake.db, "USD", 100_000);
		expect(fake.executed[0]?.params).toEqual(["USD", 1000]);

		fake.clearExecuted();
		const floored = await queryBocRateHistoryFrom(fake.db, "USD", 0);
		expect(fake.executed[0]?.params).toEqual(["USD", 1]);
		expect(floored).toHaveLength(1);
	});
});
