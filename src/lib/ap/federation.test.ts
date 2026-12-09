import { exportJwk, generateCryptoKeyPair } from "@fedify/fedify/sig";
import { describe, expect, it } from "vitest";
import {
	buildNoteActivity,
	buildNoteObject,
	createFederation,
	loadActorKeyPair,
} from "@/lib/ap/federation";
import { domainOf, type Note, type NoteAttachment } from "@/lib/ap/storage";
import { fakeD1, fakeKv } from "@/lib/testing/fake-d1";

const ORIGIN = "https://fdke.vin";
const NOTE_ID = "01KM1P8N00SAED8ZJQHD5ZW8D6";
const NOTE_URL = `${ORIGIN}/notes/${NOTE_ID}/`;
const AP_HEADERS = { Accept: "application/activity+json" };
const ADDRESSING = {
	origin: ORIGIN,
	actorId: new URL("/actor", ORIGIN),
	followersUri: new URL("/users/fdkevin/followers", ORIGIN),
};

const note = (overrides: Partial<Note> = {}): Note => ({
	id: NOTE_ID,
	title: null,
	content: "Hello fediverse.",
	summary: null,
	publishDate: new Date("2026-03-19T00:00:00.000Z"),
	updatedDate: new Date("2026-03-20T12:00:00.000Z"),
	source: "telegram",
	...overrides,
});

const att = (url: string): NoteAttachment => ({
	id: "a",
	url,
	mediaType: "image/jpeg",
	name: "photo",
	width: null,
	height: null,
});

async function testEnv(): Promise<Env> {
	const { db, sqlite } = fakeD1();
	sqlite
		.prepare(
			`INSERT INTO ap_notes (id, content, published_at, updated_at, created_at, source)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.run(
			NOTE_ID,
			"Hello fediverse.",
			"2026-03-19T00:00:00.000Z",
			"2026-03-19T00:00:00.000Z",
			"2026-03-19T00:00:00.000Z",
			"telegram",
		);
	const { privateKey } = await generateCryptoKeyPair("RSASSA-PKCS1-v1_5");
	return {
		AP_FEDIFY_KV: fakeKv(),
		AP_DELIVERY_QUEUE: { send: async () => undefined, sendBatch: async () => undefined },
		AP_RSA_PRIVATE_KEY: JSON.stringify(await exportJwk(privateKey)),
		DATABASE: db,
	} as unknown as Env;
}

describe("ActivityPub federation", () => {
	it("serves WebFinger, Actor, Note negotiation, and paginated Outbox", async () => {
		const env = await testEnv();
		const fed = await createFederation(env);
		const fetchAp = (url: string, headers: HeadersInit = AP_HEADERS) =>
			fed.fetch(new Request(url, { headers }), { contextData: env });

		const wf = await fetchAp(`${ORIGIN}/.well-known/webfinger?resource=acct:fdkevin@fdke.vin`, {});
		expect(wf.status).toBe(200);
		expect(await wf.json()).toMatchObject({
			subject: "acct:fdkevin@fdke.vin",
			links: expect.arrayContaining([
				expect.objectContaining({ href: `${ORIGIN}/actor`, rel: "self" }),
			]),
		});

		const actor = await fetchAp(`${ORIGIN}/actor`);
		expect(actor.status).toBe(200);
		expect(await actor.json()).toMatchObject({
			id: `${ORIGIN}/actor`,
			preferredUsername: "fdkevin",
			inbox: `${ORIGIN}/users/fdkevin/inbox`,
			outbox: `${ORIGIN}/users/fdkevin/outbox`,
			followers: `${ORIGIN}/users/fdkevin/followers`,
			publicKey: { id: `${ORIGIN}/actor#main-key`, owner: `${ORIGIN}/actor` },
		});

		const apNote = await fetchAp(NOTE_URL);
		expect(apNote.status).toBe(200);
		expect(await apNote.json()).toMatchObject({
			type: "Note",
			id: NOTE_URL,
			attributedTo: `${ORIGIN}/actor`,
		});

		const html = await fed.fetch(new Request(NOTE_URL, { headers: { Accept: "text/html" } }), {
			contextData: env,
			onNotAcceptable: () => new Response("astro"),
		});
		expect(await html.text()).toBe("astro");

		const outbox = await fetchAp(`${ORIGIN}/users/fdkevin/outbox`);
		expect(await outbox.json()).toMatchObject({
			type: "OrderedCollection",
			totalItems: 1,
			first: `${ORIGIN}/users/fdkevin/outbox?cursor=0`,
		});

		const page = await fetchAp(`${ORIGIN}/users/fdkevin/outbox?cursor=0`);
		expect(await page.json()).toMatchObject({
			type: "OrderedCollectionPage",
			orderedItems: [
				expect.objectContaining({
					type: "Create",
					object: expect.objectContaining({ id: NOTE_URL }),
				}),
			],
		});
	});
});

describe("buildNoteObject & buildNoteActivity", () => {
	it("builds Create, Update, and Delete activities with deterministic ids and attachments", async () => {
		const create = await buildNoteActivity("Create", note({ summary: "TL;DR" }), {
			...ADDRESSING,
			htmlContent: "<p>Hello fediverse.</p>",
			attachments: [att(`${ORIGIN}/media/1.jpg`), att(`${ORIGIN}/media/2.jpg`)],
		}).toJsonLd();
		expect(create).toMatchObject({
			type: "Create",
			id: `${NOTE_URL}#create`,
			actor: `${ORIGIN}/actor`,
			to: "as:Public",
			cc: `${ORIGIN}/users/fdkevin/followers`,
			published: "2026-03-19T00:00:00Z",
			object: {
				type: "Note",
				id: NOTE_URL,
				content: "<p>Hello fediverse.</p>",
				summary: "TL;DR",
				source: { content: "Hello fediverse.", mediaType: "text/markdown" },
				attachment: [
					expect.objectContaining({ type: "Document", url: `${ORIGIN}/media/1.jpg` }),
					expect.objectContaining({ type: "Document", url: `${ORIGIN}/media/2.jpg` }),
				],
			},
		});

		expect(
			await buildNoteActivity("Update", note(), {
				...ADDRESSING,
				htmlContent: "<p>edited</p>",
			}).toJsonLd(),
		).toMatchObject({ type: "Update", id: `${NOTE_URL}#updates/2026-03-20T12:00:00.000Z` });

		expect(await buildNoteActivity("Delete", NOTE_ID, ADDRESSING).toJsonLd()).toMatchObject({
			type: "Delete",
			id: `${NOTE_URL}#delete`,
			object: { type: "Tombstone", id: NOTE_URL },
		});

		const plain = (await buildNoteObject(note(), {
			...ADDRESSING,
			origin: `${ORIGIN}/`,
			htmlContent: "<p>hi</p>",
		}).toJsonLd()) as Record<string, unknown>;
		expect(plain.id).toBe(NOTE_URL);
		expect(plain.summary).toBeUndefined();
		expect(plain.attachment).toBeUndefined();
	});
});

describe("loadActorKeyPair & domainOf", () => {
	it("derives a matching public key and rejects missing/invalid secrets", async () => {
		const { privateKey: raw } = await generateCryptoKeyPair("RSASSA-PKCS1-v1_5");
		const { privateKey, publicKey } = await loadActorKeyPair({
			AP_RSA_PRIVATE_KEY: JSON.stringify(await exportJwk(raw)),
		} as unknown as Env);
		const data = new TextEncoder().encode("federation");
		const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, data);
		expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, sig, data)).toBe(true);
		await expect(loadActorKeyPair({} as unknown as Env)).rejects.toThrow(/not configured/);
		await expect(
			loadActorKeyPair({ AP_RSA_PRIVATE_KEY: "not-json" } as unknown as Env),
		).rejects.toThrow(/valid JSON/);
	});

	it("normalizes actor hosts and rejects unparseable input", () => {
		expect(domainOf("https://Mastodon.Social/users/alice")).toBe("mastodon.social");
		expect(domainOf("spam.example")).toBe("spam.example");
		expect(domainOf("https://localhost:8080/actor")).toBe("localhost:8080");
		expect(domainOf("")).toBeNull();
		expect(domainOf("   ")).toBeNull();
	});
});
