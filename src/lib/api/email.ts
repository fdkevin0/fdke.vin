import { env } from "cloudflare:workers";

export async function listEmails() {
	const objects: R2Object[] = [];
	let cursor: string | undefined;

	do {
		const listed = await env.EMAIL_BUCKET.list({
			prefix: "emails/",
			...(cursor ? { cursor } : {}),
		});
		objects.push(...listed.objects);
		cursor = listed.truncated ? listed.cursor : undefined;
	} while (cursor);

	return objects.map((object) => {
		const metadata = (object.customMetadata ?? {}) as Record<string, string | undefined>;
		const parsedDate = new Date(metadata.date || "");
		return {
			key: object.key.split("/")[1]?.split(".")[0] || object.key,
			size: object.size,
			date: Number.isNaN(parsedDate.getTime()) ? "Unknown" : parsedDate.toISOString(),
			metadata,
		};
	});
}

export async function getEmailContent(key: string): Promise<string | null> {
	const object = await env.EMAIL_BUCKET.get(`emails/${key}.eml`);
	return object ? object.text() : null;
}
