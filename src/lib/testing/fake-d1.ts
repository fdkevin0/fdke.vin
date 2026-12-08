import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

export interface FakeStatement {
	sql: string;
	params: unknown[];
}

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

	const executed: FakeStatement[] = [];

	const execStatement = (sql: string, params: unknown[]) => {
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

	interface Stmt {
		bind(...bound: unknown[]): Stmt;
		run(): Promise<ReturnType<typeof execStatement>>;
		all(): Promise<ReturnType<typeof execStatement>>;
		first(colName?: string): Promise<unknown>;
		_execute(): ReturnType<typeof execStatement>;
	}

	const makeStatement = (sql: string, params: unknown[] = []): Stmt => ({
		bind: (...bound: unknown[]) => makeStatement(sql, bound),
		run: async () => execStatement(sql, params),
		all: async () => execStatement(sql, params),
		first: async (colName?: string) => {
			executed.push({ sql, params: [...params] });
			const row = sqlite.prepare(sql).get(...(params as SQLInputValue[])) as
				Record<string, unknown> | undefined;
			if (!row) return null;
			return colName !== undefined ? (row[colName] ?? null) : { ...row };
		},
		_execute: () => execStatement(sql, params),
	});

	const database = {
		prepare: (sql: string) => makeStatement(sql),
		batch: async (statements: Stmt[]) => {
			sqlite.exec("BEGIN");
			try {
				const results = statements.map((stmt) => stmt._execute());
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

export function fakeD1Env() {
	const fake = fakeD1();
	return { ...fake, env: { DATABASE: fake.db } as unknown as Env };
}
