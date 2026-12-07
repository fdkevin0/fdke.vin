import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

/**
 * A D1-compatible test database backed by Node's built-in in-memory SQLite
 * (`node:sqlite`). Runs real SQL against the repository's `migrations/*.sql`
 * schema while recording every executed statement for query-shape assertions.
 */
export interface FakeStatement {
	sql: string;
	params: unknown[];
}

export interface FakeD1Options {
	/** Apply the repository's `migrations/*.sql` files on creation (default: true). */
	migrations?: boolean;
	/** Additional SQL script(s) to execute after migrations. */
	sql?: string | string[];
}

export interface FakeDatabase {
	/** Pass to code under test in place of a `D1Database`. */
	db: D1Database;
	/** Underlying in-memory SQLite connection for direct test setup or inspection. */
	sqlite: DatabaseSync;
	/** Every prepared or batched statement run, in order, with its bound parameters. */
	executed: FakeStatement[];
	/** The subset of {@link executed} that writes. */
	writes(): FakeStatement[];
	/** Clear recorded statements after seeding test fixtures through `db`. */
	clearExecuted(): void;
	/** Close the underlying in-memory database. */
	close(): void;
}

interface InternalStatement {
	bind(...bound: unknown[]): InternalStatement;
	run(): Promise<{
		results: unknown[];
		success: true;
		meta: { changes: number; last_row_id: number };
	}>;
	first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
	all<T = Record<string, unknown>>(): Promise<{
		results: T[];
		success: true;
		meta: { changes: number; last_row_id: number };
	}>;
	_execute(): {
		results: unknown[];
		success: true;
		meta: { changes: number; last_row_id: number };
	};
}

const MIGRATIONS_DIR = fileURLToPath(new URL("../../../migrations", import.meta.url));
let cachedMigrations: string[] | null = null;

function loadMigrations(): string[] {
	if (cachedMigrations === null) {
		cachedMigrations = readdirSync(MIGRATIONS_DIR)
			.filter((name) => name.endsWith(".sql"))
			.sort()
			.map((name) => readFileSync(join(MIGRATIONS_DIR, name), "utf8"));
	}
	return cachedMigrations;
}

function toPlainRow<T>(row: Record<string, unknown>): T {
	return { ...row } as T;
}

function toSqlParams(params: unknown[]): SQLInputValue[] {
	return params as SQLInputValue[];
}

export function fakeD1(options: FakeD1Options = {}): FakeDatabase {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec("PRAGMA foreign_keys = ON;");

	if (options.migrations ?? true) {
		for (const migration of loadMigrations()) {
			sqlite.exec(migration);
		}
	}

	if (options.sql !== undefined) {
		const scripts = Array.isArray(options.sql) ? options.sql : [options.sql];
		for (const script of scripts) {
			sqlite.exec(script);
		}
	}

	const executed: FakeStatement[] = [];
	const readChanges = () => {
		const row = sqlite.prepare("SELECT changes() AS c").get() as { c: number | bigint };
		return Number(row.c);
	};

	const makeStatement = (sql: string, params: unknown[]): InternalStatement => {
		const record = () => executed.push({ sql, params: [...params] });

		return {
			bind(...bound: unknown[]) {
				return makeStatement(sql, bound);
			},
			run: async () => {
				record();
				const info = sqlite.prepare(sql).run(...toSqlParams(params));
				return {
					results: [],
					success: true,
					meta: {
						changes: Number(info.changes),
						last_row_id: Number(info.lastInsertRowid),
					},
				};
			},
			first: async <T = Record<string, unknown>>(colName?: string) => {
				record();
				const row = sqlite.prepare(sql).get(...toSqlParams(params)) as
					Record<string, unknown> | undefined;
				if (!row) return null;
				if (colName !== undefined) return (row[colName] ?? null) as T | null;
				return toPlainRow<T>(row);
			},
			all: async <T = Record<string, unknown>>() => {
				record();
				const prepared = sqlite.prepare(sql);
				const rows = prepared
					.all(...toSqlParams(params))
					.map((row) => toPlainRow<T>(row as Record<string, unknown>));
				return {
					results: rows,
					success: true,
					meta: {
						changes: readChanges(),
						last_row_id: 0,
					},
				};
			},
			_execute() {
				record();
				const prepared = sqlite.prepare(sql);
				if (prepared.columns().length > 0) {
					const rows = prepared
						.all(...toSqlParams(params))
						.map((row) => toPlainRow(row as Record<string, unknown>));
					return {
						results: rows,
						success: true,
						meta: {
							changes: readChanges(),
							last_row_id: 0,
						},
					};
				}
				const info = prepared.run(...toSqlParams(params));
				return {
					results: [],
					success: true,
					meta: {
						changes: Number(info.changes),
						last_row_id: Number(info.lastInsertRowid),
					},
				};
			},
		};
	};

	const database = {
		prepare(sql: string) {
			return makeStatement(sql, []);
		},
		batch: async (statements: InternalStatement[]) => {
			sqlite.exec("BEGIN");
			try {
				const results = statements.map((statement) => statement._execute());
				sqlite.exec("COMMIT");
				return results;
			} catch (error) {
				sqlite.exec("ROLLBACK");
				throw error;
			}
		},
		exec: async (sql: string) => {
			sqlite.exec(sql);
			return { count: 1, duration: 0 };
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
		close: () => sqlite.close(),
	};
}

/** The same database, wrapped as an `Env` for code that takes bindings rather than a database. */
export function fakeD1Env(options?: FakeD1Options) {
	const fake = fakeD1(options);
	return { ...fake, env: { DATABASE: fake.db } as unknown as Env };
}
