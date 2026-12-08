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

async function getEmailBucket(): Promise<R2Bucket> {
	return (await requireCloudflareEnv("EMAIL_BUCKET")).EMAIL_BUCKET;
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
		const parsedDate = new Date(metadata?.date || "");
		return {
			key: object.key.split("/")[1]?.split(".")[0] || object.key,
			size: object.size,
			date: Number.isNaN(parsedDate.getTime()) ? "Unknown" : parsedDate.toISOString(),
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
	const object = await (await getEmailBucket()).get(`emails/${key}.eml`);
	return object ? object.text() : null;
}
