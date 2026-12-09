const stmt = (db: D1Database, sql: string, params: unknown[]) =>
	params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);

export const dbAll = async <T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> =>
	(await stmt(db, sql, params).all<T>()).results ?? [];

export const dbFirst = <T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> =>
	stmt(db, sql, params).first<T>();

export const dbRun = (db: D1Database, sql: string, ...params: unknown[]) =>
	stmt(db, sql, params).run();

export const dbChanged = async (
	db: D1Database,
	sql: string,
	...params: unknown[]
): Promise<boolean> => ((await dbRun(db, sql, ...params)).meta.changes ?? 0) > 0;
