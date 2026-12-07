import { requireCloudflareEnv } from "@/lib/cloudflare-runtime";

export interface EmailMetadata {
	name: string;
	date: string;
	type: string;
	contentType: string;
	from: string;
	to: string;
	subject: string;
}

export interface EmailSummary {
	key: string;
	size: number;
	date: string;
	metadata: EmailMetadata;
}

export async function listEmails(): Promise<EmailSummary[]> {
	const bucket = await getEmailBucket();
	const objects: R2Object[] = [];
	let cursor: string | undefined;

	do {
		const listed = await bucket.list({ prefix: "emails/", ...(cursor ? { cursor } : {}) });
		objects.push(...listed.objects);
		cursor = listed.truncated ? listed.cursor : undefined;
	} while (cursor);

	return objects.map((object) => {
		const metadata = object.customMetadata as unknown as EmailMetadata | undefined;
		const keyParts = object.key.split("/")[1]?.split(".");
		const dateStr = metadata?.date || "";
		const parsedDate = new Date(dateStr);
		const isValidDate = !Number.isNaN(parsedDate.getTime());

		return {
			key: keyParts?.[0] || object.key,
			size: object.size,
			date: isValidDate ? parsedDate.toISOString() : "Unknown",
			metadata: metadata || {
				name: object.key,
				contentType: "application/octet-stream",
				type: "unknown",
				date: "",
				from: "",
				to: "",
				subject: "",
			},
		};
	});
}

export async function getEmailContent(key: string): Promise<string | null> {
	const bucket = await getEmailBucket();
	const object = await bucket.get(`emails/${key}.eml`);
	if (!object) {
		return null;
	}

	return object.text();
}

async function getEmailBucket(): Promise<R2Bucket> {
	return (await requireCloudflareEnv("EMAIL_BUCKET")).EMAIL_BUCKET;
}
