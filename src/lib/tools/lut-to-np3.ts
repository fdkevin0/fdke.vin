import { Buffer } from "node:buffer";

type Vec3 = [number, number, number];

export type CubeLut = {
	title: string | null;
	size: number;
	domainMin: Vec3;
	domainMax: Vec3;
	table: Vec3[];
	metadata: string[];
};

export type ConversionOptions = {
	name?: string;
	grayWeight?: number;
};

const BAND_HUES = [0, 30, 60, 120, 180, 240, 270, 300] as const;
const GRADING_PROBES = [
	[0.18, 0x178], // shadows
	[0.5, 0x174], // midTone
	[0.82, 0x170], // highlights
] as const;
const CURVE_ANCHORS = [0, 24, 48, 80, 128, 176, 224, 255] as const;

const TONECURVE_TEMPLATE_BASE64 =
	"TkNQAAAAAQAAAAAEMDMxMAAAAgAAAAAUdG9uZWN1cnZlLW5vb3AAAAAAAAAAAAMAAAAAAgAgAAAEAAAAAAIAAAAABQAAAAAC/wEAAAYAAAAAAogEAAAHAAAAAAKCBAAACAAAAAAC/wQAAAkAAAAAAv8EAAAKAAAAAAL/BAAACwAAAAAC/wQAAAwAAAAAAv8AAAANAAAAAAL/AAAADgAAAAAC/wQAAA8AAAAAAv8BAAAQAAAAAAL/AQAAEQAAAAAC/wEAABIAAAAAAv8BAAATAAAAAAL/AQAAFAAAAAACgAEAABUAAAAAAv8KAAAWAAAAAAKEBAAAFwAAAAAC/wQAABgAAAAAAv8EAAAZAAAAAAIBAQAAGgAAAAACAQEAABsAAAAAAgEBAAAcAAAAAAIBAQAAHQAAAAACAQEAAB4AAAAAAoABAAAfAAAAAByAgICAgICAgICAgICAgICAgICAgICAgIABAQEAAAAgAAAAABSAAICAgACAgIAAgIABAQEAsgGAAQAAAAIAAAJCSTAA/wD/AQADAACAgP//AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIABAAGAAgACgAMAA4AEAASABQAFgAYABoAHAAeACAAIgAkACYAKAAqACwALgAwADIANAA2ADgAOgA8AD4AQABCAEQARgBIAEoATABOAFAAUgBUAFYAWABaAFwAXgBgAGIAZABmAGgAagBsAG4AcAByAHQAdgB4AHoAfAB+AIAAggCEAIYAiACKAIwAjgCQAJIAlACWAJgAmgCcAJ4AoACiAKQApgCoAKoArACuALAAsgC0ALYAuAC6ALwAvgDAAMIAxADGAMgAygDMAM4A0ADSANQA1gDYANoA3ADeAOAA4gDkAOYA6ADqAOwA7gDwAPIA9AD2APgA+gD8AP4BAAEB/QP9Bf0H/Qn9C/0N/Q/9Ef0T/RX9F/0Z/Rv9Hf0f/SH9I/0l/Sf9Kf0r/S39L/0x/TP9Nf03/Tn9O/09/T/9Qf1D/UX9R/1J/Uv9Tf1P/VH9U/1V/Vf9Wf1b/V39X/1h/WP9Zf1n/Wn9a/1t/W/9cf1z/XX9d/15/Xv9ff1//YH9g/2F/Yf9if2L/Y39j/2R/ZP9lf2X/Zn9m/2d/Z/9of2j/aX9p/2p/av9rf2v/bH9s/21/bf9uf27/b39v/3B/cP9xf3H/cn9y/3N/c/90f3T/dX91/3Z/dv93f3f/eH94/3l/ef96f3r/e397/3x/fP99f33/fn9+/39/f/8AAAAA";

export function convertCubeToNp3(
	input: string,
	options: ConversionOptions,
): { buffer: Uint8Array; filename: string } {
	const lut = parseCubeLut(input);
	validateSupport(lut);
	const name = sanitizeName(options.name || lut.title || "ConvertedLUT");
	return {
		buffer: serializeProfile(lut, name, clamp(options.grayWeight ?? 0.8, 0, 1)),
		filename: `${name}.NP3`,
	};
}

function parseCubeLut(input: string): CubeLut {
	let title: string | null = null;
	let size: number | null = null;
	let domainMin: Vec3 = [0, 0, 0];
	let domainMax: Vec3 = [1, 1, 1];
	const metadata: string[] = [];
	const table: Vec3[] = [];

	for (const rawLine of input.split(/\r?\n/u)) {
		const line = rawLine.trim();
		if (!line) continue;
		if (line.startsWith("#")) {
			metadata.push(line);
			continue;
		}
		const upper = line.toUpperCase();
		if (upper.startsWith("TITLE")) {
			const match = line.match(/TITLE\s+"(.*)"/iu);
			title = match?.[1] ?? line.slice(5).trim().replace(/^"|"$/gu, "");
		} else if (upper.startsWith("LUT_1D_SIZE")) {
			throw new Error("Only 3D .cube LUTs are supported.");
		} else if (upper.startsWith("LUT_3D_SIZE")) {
			size = Number.parseInt(line.split(/\s+/u)[1] ?? "", 10);
		} else if (upper.startsWith("DOMAIN_MIN") || upper.startsWith("DOMAIN_MAX")) {
			const [, r, g, b] = line.split(/\s+/u);
			const vec: Vec3 = [Number(r), Number(g), Number(b)];
			if (upper.startsWith("DOMAIN_MIN")) domainMin = vec;
			else domainMax = vec;
		} else {
			const parts = line.split(/\s+/u);
			if (parts.length === 3) table.push([Number(parts[0]), Number(parts[1]), Number(parts[2])]);
		}
	}

	if (!size || Number.isNaN(size) || size < 2) throw new Error("Missing or invalid LUT_3D_SIZE.");
	const expectedSize = size ** 3;
	if (table.length !== expectedSize) {
		throw new Error(`Expected ${expectedSize} LUT rows, got ${table.length}.`);
	}
	return { domainMax, domainMin, metadata, size, table, title };
}

function validateSupport(lut: CubeLut): void {
	if (lut.domainMin.join(",") !== "0,0,0" || lut.domainMax.join(",") !== "1,1,1") {
		throw new Error("Only unit-domain LUTs are supported: DOMAIN_MIN 0 0 0 / DOMAIN_MAX 1 1 1.");
	}
	const knownMetadata = lut.metadata
		.filter((line) => /^#(inputgamma|outputgamma|imageprofile|colorspace|gamma)/iu.test(line))
		.join(" ");
	const combined = `${knownMetadata} ${lut.title ?? ""}`.toLowerCase();

	if (/rec\.?709/u.test(combined)) {
		throw new Error(
			"Detected Rec.709 metadata. First version only supports sRGB-like display LUTs.",
		);
	}
	if (/gamma ?2\.4/u.test(combined)) {
		throw new Error(
			"Detected gamma 2.4 metadata. First version only supports sRGB-like display LUTs.",
		);
	}
	if (/ log|slog|v-log|logc|cineon|aces|pq|hlg|scene-referred/u.test(combined)) {
		throw new Error("Detected unsupported log, HDR, ACES, or scene-referred metadata.");
	}
}

function fitToneCurveRaw(lut: CubeLut, grayWeight: number): number[] {
	const result: number[] = [];
	let prev = 0;
	for (let i = 0; i < 257; i += 1) {
		const x = i / 256;
		const output = lutSample(lut, [x, x, x]);
		let value = luminance(output);
		if (grayWeight < 1) {
			value = grayWeight * value + (1 - grayWeight) * ((output[0] + output[1] + output[2]) / 3);
		}
		prev = Math.max(prev, Math.round(clamp(value, 0, 1) * 32767));
		result.push(prev);
	}
	result[256] = 32767;
	return result;
}

function fitColorBand(lut: CubeLut, hueDeg: number): Vec3 {
	let hueSum = 0;
	let satSum = 0;
	let valSum = 0;
	for (const sat of [0.35, 0.65, 0.95]) {
		for (const val of [0.45, 0.7, 0.9]) {
			const [hout, sout, vout] = rgbToHsv(lutSample(lut, hsvToRgb(hueDeg, sat, val)));
			hueSum += shortestHueDelta(hueDeg, hout);
			satSum += (sout - sat) * 100;
			valSum += (vout - val) * 100;
		}
	}
	return [
		clampInt(hueSum / 9 / 1.8, -100, 100),
		clampInt(satSum / 9, -100, 100),
		clampInt(valSum / 9, -100, 100),
	];
}

function fitGradingRange(lut: CubeLut, probe: number): Vec3 {
	const output = lutSample(lut, [probe, probe, probe]);
	const [hue, sat] = rgbToHsv(output);
	return [
		sat < 0.015 ? 0 : Math.round(hue) % 360,
		sat < 0.015 ? 0 : clampInt(sat * 100, -100, 100),
		clampInt((luminance(output) - luminance([probe, probe, probe])) * 100, -100, 100),
	];
}

function fitGlobalSaturation(lut: CubeLut): number {
	let sum = 0;
	for (const hueDeg of BAND_HUES) {
		for (const sat of [0.55, 0.8]) {
			const [, outputSat] = rgbToHsv(lutSample(lut, hsvToRgb(hueDeg, sat, 0.75)));
			sum += (outputSat - sat) * 100;
		}
	}
	return clampInt((sum / (BAND_HUES.length * 2)) * 0.6, -100, 100);
}

function serializeProfile(lut: CubeLut, name: string, grayWeight: number): Uint8Array {
	const bytes = Buffer.from(TONECURVE_TEMPLATE_BASE64, "base64");
	const data = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const writeByte = (offset: number, value: number, min: number, max: number, scale = 1) => {
		data[offset] = clampInt(0x80 + clamp(value, min, max) * scale, 0, 255);
	};

	data.fill(0, 0x18, 0x18 + 19);
	for (let i = 0; i < name.length; i += 1) data[0x18 + i] = name.charCodeAt(i);

	writeByte(0x52, 2, -3, 9, 4); // sharpening
	writeByte(0xf2, 1, -5, 5, 4); // mid-range sharpening
	writeByte(0x5c, 0.5, -5, 5, 4); // clarity
	writeByte(0x142, fitGlobalSaturation(lut), -100, 100);

	for (const [index, hueDeg] of BAND_HUES.entries()) {
		const offset = 0x14c + index * 3;
		const [hue, chroma, brightness] = fitColorBand(lut, hueDeg);
		writeByte(offset, hue, -100, 100);
		writeByte(offset + 1, chroma, -100, 100);
		writeByte(offset + 2, brightness, -100, 100);
	}

	for (const [probe, offset] of GRADING_PROBES) {
		const [hue, chroma, brightness] = fitGradingRange(lut, probe);
		const wrappedHue = ((hue % 360) + 360) % 360;
		data[offset] = 0x80 + (wrappedHue >> 8);
		data[offset + 1] = wrappedHue & 0xff;
		writeByte(offset + 2, chroma, -100, 100);
		writeByte(offset + 3, brightness, -100, 100);
	}

	writeByte(0x180, 50, 0, 100); // color grading blending
	writeByte(0x182, 0, -100, 100); // color grading balance

	const toneCurveRaw = fitToneCurveRaw(lut, grayWeight);
	data.fill(0, 0x194, 0x194 + 41);
	data[0x194] = CURVE_ANCHORS.length;
	for (const [index, x] of CURVE_ANCHORS.entries()) {
		const y =
			x === 0 || x === 255 ? x : clampInt(((toneCurveRaw[x] ?? 32767) / 32767) * 255, 0, 255);
		data[0x195 + index * 2] = x;
		data[0x196 + index * 2] = y;
	}

	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	for (let i = 0; i < 257; i += 1) {
		view.setUint16(0x1cc + i * 2, clampInt(toneCurveRaw[i] ?? 32767, 0, 32767), false);
	}
	return data;
}

function lutSample(lut: CubeLut, [r, g, b]: Vec3): Vec3 {
	const max = lut.size - 1;
	const [x, y, z] = [clamp(r, 0, 1) * max, clamp(g, 0, 1) * max, clamp(b, 0, 1) * max];
	const [x0, y0, z0] = [Math.floor(x), Math.floor(y), Math.floor(z)];
	const [x1, y1, z1] = [Math.min(x0 + 1, max), Math.min(y0 + 1, max), Math.min(z0 + 1, max)];
	const [tx, ty, tz] = [x - x0, y - y0, z - z0];
	const at = (ri: number, gi: number, bi: number): Vec3 =>
		lut.table[ri + lut.size * (gi + lut.size * bi)] ?? [0, 0, 0];
	const slice = (zi: number, i: 0 | 1 | 2) =>
		lerp(
			lerp(at(x0, y0, zi)[i], at(x1, y0, zi)[i], tx),
			lerp(at(x0, y1, zi)[i], at(x1, y1, zi)[i], tx),
			ty,
		);
	const ch = (i: 0 | 1 | 2) => clamp(lerp(slice(z0, i), slice(z1, i), tz), 0, 1);
	return [ch(0), ch(1), ch(2)];
}

function rgbToHsv([r, g, b]: Vec3): Vec3 {
	const max = Math.max(r, g, b);
	const delta = max - Math.min(r, g, b);
	let h = 0;
	if (delta !== 0) {
		if (max === r) h = ((g - b) / delta) % 6;
		else if (max === g) h = (b - r) / delta + 2;
		else h = (r - g) / delta + 4;
		h *= 60;
		if (h < 0) h += 360;
	}
	return [h, max === 0 ? 0 : delta / max, max];
}

function hsvToRgb(hDeg: number, s: number, v: number): Vec3 {
	const ch = (n: number) => {
		const k = (n + hDeg / 60) % 6;
		return v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
	};
	return [ch(5), ch(3), ch(1)];
}

export function shortestHueDelta(from: number, to: number): number {
	return ((((to - from + 180) % 360) + 360) % 360) - 180;
}

const luminance = ([r, g, b]: Vec3) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const sanitizeName = (value: string) =>
	(value.replace(/[^A-Za-z0-9 _-]+/gu, "").trim() || "ConvertedLUT").slice(0, 19);
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const clampInt = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, Math.round(value)));
