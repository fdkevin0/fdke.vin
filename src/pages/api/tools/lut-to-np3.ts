export const prerender = false;

import { apiRoute, getErrorMessage, HttpError } from "@/lib/api/http";
import { convertCubeToNp3 } from "@/lib/tools/lut-to-np3";

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

function contentDisposition(filename: string): string {
	const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
	const rfc5987 = encodeURIComponent(filename).replace(
		/[!'()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `attachment; filename="${ascii}"; filename*=UTF-8''${rfc5987}`;
}

export const POST = apiRoute(
	"tools.lut-to-np3",
	"Failed to convert LUT to NP3.",
	async ({ request }) => {
		try {
			const form = await request.formData();
			const file = form.get("file");
			if (!(file instanceof File)) throw new Error("Missing .cube file.");
			if (!file.name.toLowerCase().endsWith(".cube")) {
				throw new Error("Only .cube files are supported in this tool.");
			}
			if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
				throw new Error("File size must be between 1 byte and 2 MB.");
			}

			const rawWeight = form.get("grayWeight");
			const grayWeight = typeof rawWeight === "string" ? Number(rawWeight) : 0.8;
			if (!Number.isFinite(grayWeight)) throw new Error("Invalid gray-axis weighting.");

			const rawName = form.get("name");
			const { buffer, filename } = convertCubeToNp3(await file.text(), {
				grayWeight,
				name: typeof rawName === "string" ? rawName : "",
			});
			return new Response(buffer as unknown as BodyInit, {
				headers: {
					"Cache-Control": "no-store",
					"Content-Disposition": contentDisposition(filename),
					"Content-Type": "application/octet-stream",
				},
			});
		} catch (error) {
			throw new HttpError(400, getErrorMessage(error, "Failed to convert LUT to NP3."));
		}
	},
);
