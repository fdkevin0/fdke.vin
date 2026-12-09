import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../../migrations", import.meta.url));
const migrations = readdirSync(MIGRATIONS_DIR)
	.filter((name) => name.endsWith(".sql"))
	.sort()
	.map((name) => readFileSync(join(MIGRATIONS_DIR, name), "utf8"));

/** In-memory `node:sqlite` test double for Cloudflare D1 with `migrations/*.sql` applied. */
export function fakeD1() {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec("PRAGMA foreign_keys = ON;");
	for (const migration of migrations) sqlite.exec(migration);

	const executed: { sql: string; params: unknown[] }[] = [];

	const exec = (sql: string, params: unknown[]) => {
		executed.push({ sql, params: [...params] });
		const prepared = sqlite.prepare(sql);
		const args = params as SQLInputValue[];
		if (prepared.columns().length > 0) {
			const results = prepared.all(...args).map((row) => ({ ...(row as Record<string, unknown>) }));
			return { results, success: true as const, meta: { changes: 0, last_row_id: 0 } };
		}
		const info = prepared.run(...args);
		return {
			results: [],
			success: true as const,
			meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
		};
	};

	const makeStmt = (sql: string, params: unknown[] = []) => ({
		bind: (...bound: unknown[]) => makeStmt(sql, bound),
		run: async () => exec(sql, params),
		all: async () => exec(sql, params),
		first: async (col?: string) => {
			const row = exec(sql, params).results[0];
			if (!row) return null;
			return col !== undefined ? (row[col] ?? null) : row;
		},
		_execute: () => exec(sql, params),
	});

	const database = {
		prepare: (sql: string) => makeStmt(sql),
		batch: async (stmts: ReturnType<typeof makeStmt>[]) => {
			sqlite.exec("BEGIN");
			try {
				const results = stmts.map((s) => s._execute());
				sqlite.exec("COMMIT");
				return results;
			} catch (error) {
				sqlite.exec("ROLLBACK");
				throw error;
			}
		},
	};

	return {
		db: database as unknown as D1Database,
		sqlite,
		executed,
		writes: () => executed.filter(({ sql }) => /INSERT|UPDATE|DELETE/i.test(sql)),
		clearExecuted: () => {
			executed.length = 0;
		},
	};
}

export const fakeD1Env = () => {
	const fake = fakeD1();
	return { ...fake, env: { DATABASE: fake.db } as unknown as Env };
};

/** In-memory `Map`-backed test double for Cloudflare Workers KV. */
export function fakeKv(): KVNamespace {
	const store = new Map<string, string>();
	return {
		get: async (key: string, type?: string) => {
			const value = store.get(key);
			return type === "json" && value !== undefined ? JSON.parse(value) : (value ?? null);
		},
		put: async (key: string, value: string) => {
			store.set(key, value);
		},
		delete: async (key: string) => {
			store.delete(key);
		},
		list: async (opts?: { prefix?: string }) => ({
			keys: [...store.keys()]
				.filter((k) => k.startsWith(opts?.prefix ?? ""))
				.map((name) => ({ name })),
			list_complete: true,
		}),
	} as unknown as KVNamespace;
}

/** Declarative URL-substring fetch double that records outbound URLs and Requests. */
export function routeFetch(
	routes: readonly [string, Response | ((url: string, init?: RequestInit) => Response)][],
	fallback: (url: string) => Response = () => Response.json({ success: false }, { status: 404 }),
): { fetchImpl: typeof fetch; urls: string[]; requests: Request[] } {
	const urls: string[] = [];
	const requests: Request[] = [];
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		urls.push(url);
		requests.push(new Request(url, init));
		const hit = routes.find(([needle]) => url.includes(needle));
		if (!hit) return fallback(url);
		return typeof hit[1] === "function" ? hit[1](url, init) : hit[1].clone();
	}) as typeof fetch;
	return { fetchImpl, urls, requests };
}
