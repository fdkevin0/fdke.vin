import type { APIContext, APIRoute } from "astro";
import type { z } from "zod";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";

export { parseHttpUrl } from "@/utils/url";

const BROWSER_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";

export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
		this.name = "HttpError";
	}
}

export function jsonNoStore(data: unknown, init?: ResponseInit): Response {
	const headers = new Headers(init?.headers);
	if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
	return Response.json(data, { ...init, headers });
}

/** Split `pathname` under `prefix` into exact non-empty segments (at most one trailing `/`). */
export function routeSegments(pathname: string, prefix = ""): string[] | null {
	if (prefix && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return null;
	const rest = prefix ? pathname.slice(prefix.length) : pathname;
	if (rest === "" || rest === "/") return [];
	const trimmed = rest.endsWith("/") ? rest.slice(1, -1) : rest.slice(1);
	const segments = trimmed.split("/");
	return segments.some((s) => s.length === 0) ? null : segments;
}

export const jsonError = (status: number, error: string): Response =>
	jsonNoStore({ error }, { status });

export const getErrorMessage = (error: unknown, fallback: string): string =>
	error instanceof Error ? error.message : fallback;

export const logApiError = (route: string, error: unknown, context?: Record<string, unknown>) =>
	console.error(`[api:${route}] request failed`, {
		...context,
		message: getErrorMessage(error, "Unknown error occurred"),
	});

/** Parse and validate a JSON request body at the HTTP boundary. */
export async function readJson<T extends z.ZodType>(
	request: Request,
	schema: T,
): Promise<z.output<T> | Response> {
	try {
		const res = schema.safeParse(await request.json());
		return res.success
			? res.data
			: jsonError(400, res.error.issues[0]?.message ?? "Invalid JSON body");
	} catch {
		return jsonError(400, "Invalid JSON body");
	}
}

/** Read a response stream up to `maxBytes`, returning `null` if the limit is exceeded. */
export async function readBoundedBytes(
	source: Pick<Response, "body" | "headers">,
	maxBytes: number,
): Promise<Uint8Array | null> {
	const len = Number(source.headers.get("content-length"));
	if (Number.isFinite(len) && len > maxBytes) {
		await source.body?.cancel();
		return null;
	}
	if (!source.body) return new Uint8Array(0);
	const chunks: BlobPart[] = [];
	let total = 0;
	for await (const chunk of source.body as AsyncIterable<Uint8Array<ArrayBuffer>>) {
		total += chunk.byteLength;
		if (total > maxBytes) return null;
		chunks.push(chunk);
	}
	return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

export const fetchUpstream = (url: string, headers?: Record<string, string>): Promise<Response> =>
	fetch(url, {
		headers: { ...headers, "User-Agent": BROWSER_UA },
		signal: AbortSignal.timeout(10_000),
	});

/** Reassemble text chunks split across streaming HTMLRewriter boundaries. */
export function onBufferedText(
	handler: (value: string) => void,
	onElement?: (element: Element) => void,
): HTMLRewriterElementContentHandlers {
	let buffer = "";
	return {
		element(el) {
			buffer = "";
			onElement?.(el);
		},
		text(chunk) {
			buffer += chunk.text;
			if (chunk.lastInTextNode) {
				const value = buffer.trim();
				buffer = "";
				if (value) handler(value);
			}
		},
	};
}

export function apiRoute(
	name: string,
	fallback: string,
	handler: (ctx: APIContext) => Promise<unknown>,
	options?: { status?: number },
): APIRoute {
	return async (ctx) => {
		try {
			const result = await handler(ctx);
			if (result instanceof Response) return result;
			return jsonNoStore(result, options?.status ? { status: options.status } : undefined);
		} catch (error) {
			if (!(error instanceof HttpError) || error.status >= 500) {
				logApiError(name, error, ctx.locals.user ? { user: ctx.locals.user.email } : undefined);
			}
			return error instanceof HttpError
				? jsonError(error.status, error.message)
				: jsonError(500, getErrorMessage(error, fallback));
		}
	};
}

export const authRoute = (
	name: string,
	fallback: string,
	handler: (ctx: APIContext, user: CloudflareAccessUser) => Promise<unknown>,
	options?: { status?: number },
): APIRoute =>
	apiRoute(
		name,
		fallback,
		(ctx) =>
			ctx.locals.user
				? handler(ctx, ctx.locals.user)
				: Promise.resolve(jsonError(401, "Unauthorized")),
		options,
	);

export async function withEdgeCache(
	key: Request | string,
	produce: () => Promise<Response>,
	options?: {
		cache?: Cache | undefined;
		waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
	},
): Promise<Response> {
	const cache =
		options && "cache" in options
			? options.cache
			: (globalThis.caches as unknown as { default?: Cache } | undefined)?.default;
	const cacheKey = typeof key === "string" ? new Request(key, { method: "GET" }) : key;
	const cached = await cache?.match(cacheKey);
	if (cached) return cached;

	const response = await produce();
	if (cache && response.ok) {
		const put = cache.put(cacheKey, response.clone());
		if (options?.waitUntil) options.waitUntil(put);
		else (await import("cloudflare:workers")).waitUntil(put);
	}
	return response;
}
