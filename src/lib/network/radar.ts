import { HttpError } from "@/lib/api/http";

export const RADAR_BASE_URL = "https://api.cloudflare.com/client/v4/radar";
/** Radar error codes mapped to HTTP statuses; never retried (rate budget is undocumented). */
const ERROR_CODE_STATUS: Record<number, number> = {
	2000: 500,
	2001: 400,
	2002: 422,
	1015: 429,
	7003: 404,
};

export class RadarError extends HttpError {
	readonly code: number | null;
	constructor(message: string, status: number, code: number | null = null) {
		super(status, message);
		this.name = "RadarError";
		this.code = code;
	}
}

export class RadarUnconfiguredError extends RadarError {
	constructor() {
		super("Radar is not configured", 503);
		this.name = "RadarUnconfiguredError";
	}
}

export interface RadarOptions {
	token: string | undefined;
	fetchImpl?: typeof fetch | undefined;
}

export async function radarGet<T>(
	path: string,
	params: Record<string, string | number | undefined>,
	options: RadarOptions,
): Promise<T> {
	if (!options.token) throw new RadarUnconfiguredError();

	const url = new URL(`${RADAR_BASE_URL}${path}`);
	for (const [k, v] of Object.entries(params)) {
		if (v !== undefined) url.searchParams.set(k, String(v));
	}

	const res = await (options.fetchImpl ?? fetch)(url.toString(), {
		headers: { Authorization: `Bearer ${options.token}`, Accept: "application/json" },
		signal: AbortSignal.timeout(10_000),
	});
	const env = (await res.json().catch(() => null)) as {
		success: boolean;
		errors?: { code?: number; message?: string }[];
		result?: T;
	} | null;
	const err = env?.errors?.[0];

	if (!res.ok || !env?.success) {
		const code = err?.code ?? null;
		const status = res.ok ? (code ? (ERROR_CODE_STATUS[code] ?? 502) : 502) : res.status;
		throw new RadarError(err?.message ?? `Radar request failed (${status})`, status, code);
	}
	if (env.result === undefined) throw new RadarError("Radar returned an empty result", 502);
	return env.result;
}
