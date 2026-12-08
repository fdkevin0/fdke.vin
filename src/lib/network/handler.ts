import { withEdgeCache } from "@/lib/api/http";
import { readConnection } from "@/lib/network/connection";
import { lookupIpProfile } from "@/lib/network/profile";
import { RadarError, type RadarOptions, RadarUnconfiguredError } from "@/lib/network/radar";
import * as render from "@/lib/network/render";
import { resolveHostname } from "@/lib/network/resolve";
import { type LookupTarget, parseLookupTarget } from "@/lib/network/target";

/** Must match the `custom_domain` route in `wrangler.jsonc`. */
export const LOOKUP_HOST = "ip.fdke.vin";
export const TOOL_PAGE_URL = "https://fdke.vin/tools/network";

const TEXT_HEADERS = { "Content-Type": "text/plain; charset=utf-8" };
const CORS_HEADERS = { "Access-Control-Allow-Origin": "*" };

export interface LookupHostContext extends RadarOptions {
	cache?: Cache | undefined;
	waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

const decodeSegment = (segment: string) => {
	try {
		return decodeURIComponent(segment);
	} catch {
		return null;
	}
};

export async function handleLookupHostRequest(
	request: Request,
	context: LookupHostContext,
): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("Method not allowed\n", {
			status: 405,
			headers: { ...TEXT_HEADERS, Allow: "GET, HEAD" },
		});
	}

	const url = new URL(request.url);
	const segments = url.pathname.split("/").filter(Boolean);
	if (segments[0] === "robots.txt") {
		return new Response("User-agent: *\nDisallow: /\n", { headers: TEXT_HEADERS });
	}
	const usage = () =>
		new Response(render.USAGE, {
			status: 400,
			headers: { ...TEXT_HEADERS, "Cache-Control": "no-store" },
		});
	if (segments.length > 1) return usage();

	const format = render.negotiateFormat(url, request.headers);
	const detail = render.wantsDetail(url);
	const segment = segments[0];

	if (segment === undefined || segment === "json") {
		if (format === "html") return Response.redirect(TOOL_PAGE_URL, 302);
		// A Connection describes one caller, so it is never cached or stored.
		const conn = readConnection(request);
		return formatResponse(
			format === "json" || segment === "json",
			conn,
			() => (detail ? render.renderConnectionTable(conn) : render.renderConnectionLine(conn)),
			{ "Cache-Control": "no-store" },
		);
	}

	const decoded = decodeSegment(segment);
	const target = decoded ? parseLookupTarget(decoded) : null;
	if (!target) return usage();
	if (format === "html") {
		const value = target.kind === "ip" ? target.ip : target.hostname;
		return Response.redirect(`${TOOL_PAGE_URL}/${encodeURIComponent(value)}`, 302);
	}

	return lookupResponse(request, target, format === "json", detail, context);
}

/** Shared cached lookup response for the curl host and the network page. */
export async function lookupResponse(
	request: Request,
	target: LookupTarget,
	asJson: boolean,
	detail: boolean,
	context: LookupHostContext,
): Promise<Response> {
	// Rebuild cache key from parsed target so equivalent paths/query strings share one entry.
	const key = new URL(`/${target.kind === "ip" ? target.ip : target.hostname}`, request.url);
	if (asJson) key.searchParams.set("format", "json");
	if (detail) key.searchParams.set("detail", "1");

	return withEdgeCache(
		key.toString(),
		async () => {
			try {
				const opts = { token: context.token, fetchImpl: context.fetchImpl, detail };
				const okHeaders = { "Cache-Control": "public, max-age=86400", ...CORS_HEADERS };
				if (target.kind === "ip") {
					const profile = await lookupIpProfile(target.ip, opts);
					return formatResponse(
						asJson,
						profile,
						() => (detail ? render.renderProfileTable(profile) : render.renderProfileLine(profile)),
						okHeaders,
					);
				}
				const addresses = (
					await resolveHostname(target.hostname, { fetchImpl: context.fetchImpl })
				).slice(0, 4);
				const profiles = await Promise.all(addresses.map((ip) => lookupIpProfile(ip, opts)));
				return formatResponse(
					asJson,
					{ hostname: target.hostname, addresses, profiles },
					() => render.renderHostnameText(target.hostname, profiles, detail),
					okHeaders,
				);
			} catch (error) {
				// Surface Radar errors directly without retries to protect the undocumented budget.
				const err = error instanceof RadarError ? error : new RadarError("Lookup failed", 502);
				const msg =
					err instanceof RadarUnconfiguredError
						? "Address lookups are unavailable: Radar is not configured. `curl ip.fdke.vin` still works."
						: err.message;
				const headers = {
					"Cache-Control": "no-store",
					...CORS_HEADERS,
					...(err.status === 429 ? { "Retry-After": "60" } : {}),
				};
				return formatResponse(asJson, { error: msg }, () => `${msg}\n`, headers, err.status);
			}
		},
		{ cache: context.cache, waitUntil: context.waitUntil },
	);
}

function formatResponse(
	asJson: boolean,
	data: unknown,
	renderText: () => string,
	headers: Record<string, string>,
	status = 200,
): Response {
	return new Response(asJson ? `${JSON.stringify(data, null, 2)}\n` : renderText(), {
		status,
		headers: {
			"Content-Type": asJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
			...headers,
		},
	});
}
