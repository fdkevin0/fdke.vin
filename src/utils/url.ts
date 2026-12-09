export function parseHttpUrl(raw: string, baseUrl?: string): string | null {
	try {
		const parsed = baseUrl ? new URL(raw, baseUrl) : new URL(raw);
		return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
	} catch {
		return null;
	}
}
