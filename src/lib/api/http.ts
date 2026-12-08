import type { APIContext, APIRoute } from "astro";
import type { z } from "zod";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";
import { getEdgeCache, runInBackground } from "@/lib/cloudflare-runtime";

const NO_STORE_HEADERS = {
	"Cache-Control": "no-store",
};

/**
 * Domain error carrying an explicit HTTP status code so API boundaries map
 * failures by type instead of matching error-message substrings.
 */
export class HttpError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = "HttpError";
		this.status = status;
	}
}

export function json(data: unknown, init?: ResponseInit): Response {
	return new Response(JSON.stringify(data), {
		...init,
		headers: {
			"Content-Type": "application/json",
			...(init?.headers ?? {}),
		},
	});
}

export function jsonNoStore(data: unknown, init?: ResponseInit): Response {
	return json(data, {
		...init,
		headers: {
			...NO_STORE_HEADERS,
			...(init?.headers ?? {}),
		},
	});
}

export function jsonError(status: number, error: string): Response {
	return jsonNoStore({ error }, { status });
}

export function errorResponse(error: unknown, fallback: string, defaultStatus = 500): Response {
	if (error instanceof HttpError) {
		return jsonError(error.status, error.message);
	}
	return jsonError(defaultStatus, getErrorMessage(error, fallback));
}

export function requireAccessUser(
	user: CloudflareAccessUser | null,
): CloudflareAccessUser | Response {
	return user ?? jsonError(401, "Unauthorized");
}

/** Parse and validate a JSON request body at the HTTP boundary. */
export async function readJson<T extends z.ZodType>(
	request: Request,
	schema: T,
): Promise<z.output<T> | Response> {
	try {
		const result = schema.safeParse(await request.json());
		if (result.success) return result.data;
		return jsonError(400, result.error.issues[0]?.message ?? "Invalid JSON body");
	} catch {
		return jsonError(400, "Invalid JSON body");
	}
}

export function parseHttpUrl(raw: string, baseUrl?: string): string | null {
	try {
		const parsed = baseUrl ? new URL(raw, baseUrl) : new URL(raw);
		return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
	} catch {
		return null;
	}
}

export function getErrorMessage(error: unknown, fallback: string): string {
	return error instanceof Error ? error.message : fallback;
}

export function logApiError(route: string, error: unknown, context?: Record<string, unknown>) {
	console.error(`[api:${route}] request failed`, {
		...(context ?? {}),
		message: getErrorMessage(error, "Unknown error occurred"),
	});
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
			return errorResponse(error, fallback);
		}
	};
}

export function authRoute(
	name: string,
	fallback: string,
	handler: (ctx: APIContext, user: CloudflareAccessUser) => Promise<unknown>,
	options?: { status?: number },
): APIRoute {
	return apiRoute(
		name,
		fallback,
		async (ctx) => {
			const user = requireAccessUser(ctx.locals.user);
			if (user instanceof Response) return user;
			return handler(ctx, user);
		},
		options,
	);
}

export async function withEdgeCache(
	key: Request | string,
	produce: () => Promise<Response>,
	options?: {
		cache?: Cache | undefined;
		waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
	},
): Promise<Response> {
	const cache = options && "cache" in options ? options.cache : getEdgeCache();
	const cacheKey = typeof key === "string" ? new Request(key, { method: "GET" }) : key;
	const cached = await cache?.match(cacheKey);
	if (cached) return cached;

	const response = await produce();
	if (cache && response.ok) {
		const put = cache.put(cacheKey, response.clone());
		if (options?.waitUntil) {
			options.waitUntil(put);
		} else {
			await runInBackground(put);
		}
	}
	return response;
}
