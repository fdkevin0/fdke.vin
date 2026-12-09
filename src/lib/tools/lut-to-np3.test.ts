import { describe, expect, it } from "vitest";
import { convertCubeToNp3, shortestHueDelta } from "@/lib/tools/lut-to-np3";

const IDENTITY_2X2X2_CUBE = `TITLE "Identity Test"
LUT_3D_SIZE 2
DOMAIN_MIN 0 0 0
DOMAIN_MAX 1 1 1
0 0 0
1 0 0
0 1 0
1 1 0
0 0 1
1 0 1
0 1 1
1 1 1`;

describe("shortestHueDelta", () => {
	it("computes signed shortest hue deltas across 0/180/360 degree wrap boundaries", () => {
		const cases: [number, number, number][] = [
			[45, 45, 0],
			[10, 40, 30],
			[40, 10, -30],
			[350, 10, 20],
			[300, 30, 90],
			[10, 350, -20],
			[30, 300, -90],
			[0, 180, -180],
			[180, 0, -180],
			[0, 360, 0],
			[360, 0, 0],
		];
		expect(cases.map(([from, to]) => shortestHueDelta(from, to))).toEqual(
			cases.map(([, , d]) => d),
		);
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
