import { describe, expect, it } from "vitest";
import {
	equivalentFocalLength,
	formatDistance,
	formatFocalLength,
	hyperfocalDistance,
} from "@/lib/tools/optics";

describe("optics", () => {
	it("computes H = f² / (N × c) + f and rejects non-positive/non-finite inputs", () => {
		const result = hyperfocalDistance(35, 8, 0.03);
		expect(result?.distanceMm).toBeCloseTo(5139.17, 2);
		expect(result?.nearLimitMm).toBeCloseTo(2569.58, 2);
		expect(hyperfocalDistance(0, 8, 0.03)).toBeNull();
		expect(hyperfocalDistance(35, -1, 0.03)).toBeNull();
		expect(hyperfocalDistance(35, 8, Number.NaN)).toBeNull();
	});

	it("scales equivalent focal length by target/source crop factor and rejects invalid inputs", () => {
		expect(equivalentFocalLength(35, 1.5, 1)).toBeCloseTo(23.333, 3);
		expect(equivalentFocalLength(35, 1, 1.5)).toBeCloseTo(52.5, 3);
		expect(equivalentFocalLength(35, 0, 1)).toBeNull();
		expect(equivalentFocalLength(Number.POSITIVE_INFINITY, 1, 1)).toBeNull();
	});

	it("formats distances and focal lengths", () => {
		expect([formatDistance(5139.58), formatDistance(999.4)]).toEqual(["5.14 m", "999 mm"]);
		expect([formatFocalLength(35), formatFocalLength(52.5)]).toEqual(["35 mm", "52.5 mm"]);
	});
});
