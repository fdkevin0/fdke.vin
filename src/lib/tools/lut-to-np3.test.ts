import { describe, expect, it } from "vitest";
import { convertCubeToNp3, shortestHueDelta } from "@/lib/tools/lut-to-np3";

const IDENTITY_2X2X2_CUBE = [
	'TITLE "Identity Test"',
	"LUT_3D_SIZE 2",
	"DOMAIN_MIN 0 0 0",
	"DOMAIN_MAX 1 1 1",
	"0 0 0",
	"1 0 0",
	"0 1 0",
	"1 1 0",
	"0 0 1",
	"1 0 1",
	"0 1 1",
	"1 1 1",
].join("\n");

describe("shortestHueDelta", () => {
	it("returns signed shortest difference without wrap-around", () => {
		expect(shortestHueDelta(45, 45)).toBe(0);
		expect(shortestHueDelta(10, 40)).toBe(30);
		expect(shortestHueDelta(40, 10)).toBe(-30);
	});

	it("wraps negative deltas across 0 degrees to positive shortest path", () => {
		expect(shortestHueDelta(350, 10)).toBe(20);
		expect(shortestHueDelta(300, 30)).toBe(90);
	});

	it("wraps positive deltas across 360 degrees to negative shortest path", () => {
		expect(shortestHueDelta(10, 350)).toBe(-20);
		expect(shortestHueDelta(30, 300)).toBe(-90);
	});

	it("normalizes half-turn and full-turn boundaries consistently", () => {
		expect(shortestHueDelta(0, 180)).toBe(-180);
		expect(shortestHueDelta(180, 0)).toBe(-180);
		expect(shortestHueDelta(0, 360)).toBe(0);
		expect(shortestHueDelta(360, 0)).toBe(0);
	});
});

describe("convertCubeToNp3", () => {
	it("serializes a valid NP3 binary from a 3D .cube LUT", () => {
		const { buffer, filename } = convertCubeToNp3(IDENTITY_2X2X2_CUBE, {});

		expect(filename).toBe("Identity Test.NP3");
		expect(buffer).toBeInstanceOf(Uint8Array);
		expect(new TextDecoder().decode(buffer.subarray(0, 3))).toBe("NCP");
		expect(new TextDecoder().decode(buffer.subarray(0x18, 0x18 + 13))).toBe("Identity Test");
	});
});
