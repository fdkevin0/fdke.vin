import type { ApEnv } from "@/lib/ap/runtime";
import { sha256Hex } from "@/lib/crypto";

/**
 * Proxy a remote actor's avatar through R2 (issue AP-7) so reply/like/announce
 * threads never hotlink a remote host (which would leak every reader's IP to it
 * and break when the remote image moves). The image is fetched once, stored in
 * AP_BUCKET under a content-addressed key, and served from `/api/ap/media/...`
 * like Note photo attachments. Re-proxying the same URL reuses the stored object.
 *
 * Best-effort: any failure returns `null`, and the thread renders with a
 * fallback avatar rather than failing ingestion.
 */

/** Prefix media is served from (mirrors the Telegram ingest pipeline). */
const MEDIA_PATH = "/api/ap/media/";
const AVATAR_FETCH_TIMEOUT_MS = 10_000;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

/**
 * Read a response stream up to `maxBytes`, aborting early if the payload
 * exceeds the cap so an adversarial remote host cannot OOM the Worker.
 */
async function readBoundedBytes(
	body: ReadableStream<Uint8Array> | null,
	maxBytes: number,
): Promise<Uint8Array | null> {
	if (!body) return null;
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel();
				return null;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	const merged = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return merged;
}

/**
 * Store `sourceUrl` in R2 (if not already stored) and return its served
 * `/api/ap/media/...` URL, or `null` on any failure or non-image response.
 */
export async function proxyRemoteImage(
	env: ApEnv,
	sourceUrl: string | null | undefined,
): Promise<string | null> {
	if (!sourceUrl) return null;
	let parsed: URL;
	try {
		parsed = new URL(sourceUrl);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;

	// Content-addressed by source URL hash; R2 `httpMetadata.contentType` carries
	// the MIME type so we can check R2 before making any remote network request.
	const hash = await sha256Hex(sourceUrl);
	const key = `avatars/${hash}`;

	try {
		const existing = await env.AP_BUCKET.head(key).catch(() => null);
		if (existing) {
			return `${MEDIA_PATH}${key}`;
		}

		const res = await fetch(sourceUrl, {
			redirect: "follow",
			signal: AbortSignal.timeout(AVATAR_FETCH_TIMEOUT_MS),
		});
		if (!res.ok) return null;

		const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
		if (!contentType.startsWith("image/")) {
			await res.body?.cancel();
			return null;
		}

		const contentLength = Number(res.headers.get("content-length"));
		if (Number.isFinite(contentLength) && contentLength > MAX_AVATAR_BYTES) {
			await res.body?.cancel();
			return null;
		}

		const bytes = await readBoundedBytes(res.body, MAX_AVATAR_BYTES);
		if (!bytes || bytes.byteLength === 0) return null;

		await env.AP_BUCKET.put(key, bytes, { httpMetadata: { contentType } });
		return `${MEDIA_PATH}${key}`;
	} catch {
		return null;
	}
}
