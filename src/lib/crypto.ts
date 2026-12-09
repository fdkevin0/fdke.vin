import { createHash, timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";

const sha256 = (value: string) => createHash("sha256").update(value).digest();

export const sha256Hex = (value: string): string => sha256(value).toString("hex");

/** Compare secrets by SHA-256 digest to hide both contents and lengths. */
export const timingSafeEqual = (left: string, right: string): boolean =>
	nodeTimingSafeEqual(sha256(left), sha256(right));
