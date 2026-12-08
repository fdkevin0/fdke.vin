/** Direct DoH to 1.1.1.1 — Radar has no live DNS resolver endpoint. */
const DOH_URL = "https://1.1.1.1/dns-query";
const RECORD_TYPES = [
	["A", 1],
	["AAAA", 28],
] as const;

export async function resolveHostname(
	hostname: string,
	options: { fetchImpl?: typeof fetch | undefined } = {},
): Promise<string[]> {
	const doFetch = options.fetchImpl ?? fetch;
	const answers = await Promise.all(
		RECORD_TYPES.map(async ([type, num]) => {
			const url = `${DOH_URL}?name=${encodeURIComponent(hostname)}&type=${type}`;
			const response = await doFetch(url, {
				headers: { Accept: "application/dns-json" },
				signal: AbortSignal.timeout(10_000),
			});
			if (!response.ok) return [];
			const body = (await response.json().catch(() => null)) as {
				Answer?: { type?: number; data?: string }[];
			} | null;
			return (body?.Answer ?? [])
				.filter((answer) => answer.type === num && typeof answer.data === "string")
				.map((answer) => answer.data as string);
		}),
	);
	return [...new Set(answers.flat())];
}
