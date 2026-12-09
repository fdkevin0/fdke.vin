const isPos = (...values: number[]) => values.every((v) => Number.isFinite(v) && v > 0);

/** H = f² / (N × c) + f. Returns null when any input is not a positive finite number. */
export function hyperfocalDistance(focalLengthMm: number, aperture: number, cocMm: number) {
	if (!isPos(focalLengthMm, aperture, cocMm)) return null;
	const distanceMm = (focalLengthMm * focalLengthMm) / (aperture * cocMm) + focalLengthMm;
	return { distanceMm, nearLimitMm: distanceMm / 2 };
}

/** Converts a focal length between sensors via crop factors. Returns null on non-positive input. */
export const equivalentFocalLength = (
	focalLengthMm: number,
	sourceCropFactor: number,
	targetCropFactor: number,
): number | null =>
	isPos(focalLengthMm, sourceCropFactor, targetCropFactor)
		? focalLengthMm * (targetCropFactor / sourceCropFactor)
		: null;

export const formatDistance = (distanceMm: number) =>
	distanceMm >= 1000 ? `${(distanceMm / 1000).toFixed(2)} m` : `${Math.round(distanceMm)} mm`;

export const formatFocalLength = (focalLengthMm: number) =>
	`${focalLengthMm.toFixed(Number.isInteger(focalLengthMm) ? 0 : 1)} mm`;
