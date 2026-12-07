import type { z } from "zod";
import type { CloudflareAccessUser } from "@/lib/cloudflare-access";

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
	if (!user) {
		return jsonError(401, "Unauthorized");
	}
	return user;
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

export function text(body: BodyInit | null, init?: ResponseInit): Response {
	return new Response(body, {
		...init,
		headers: {
			...NO_STORE_HEADERS,
			...(init?.headers ?? {}),
		},
	});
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
