// Shared prepared-statement boundary. D1 uses its native ordered atomic batch.
export type Value = string | number | null;
export type Changes = { meta: { changes: number } };
export type Statement = {
  sql: string;
  values: Value[];
  bind(...values: Value[]): Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<Changes>;
};
export type Database = {
  prepare(sql: string): Statement;
  /** Runs every statement in one transaction; any failure rolls all back. */
  batch(statements: Statement[]): Promise<Changes[]>;
};
export type Backend = {
  query(
    sql: string,
    values: Value[],
  ): Promise<{ rows: unknown[]; changes: number }>;
  transaction(statements: Statement[]): Promise<Changes[]>;
};

export function statements(backend: Backend) {
  const prepare = (sql: string, values: Value[] = []): Statement => ({
    sql,
    values,
    bind: (...next) => prepare(sql, next),
    first: async <T>() =>
      ((await backend.query(sql, values)).rows[0] as T | undefined) ?? null,
    all: async <T>() => ({
      results: (await backend.query(sql, values)).rows as T[],
    }),
    run: async () => ({
      meta: { changes: (await backend.query(sql, values)).changes },
    }),
  });
  return { prepare, batch: (list: Statement[]) => backend.transaction(list) };
}

// Structural subset keeps the adapter usable from native D1 and local Miniflare.
export type D1Result = {
  success: boolean;
  results?: unknown[];
  meta: { changes: number };
};
export type D1Statement = {
  bind(...values: Value[]): D1Statement;
  all(): Promise<D1Result>;
};
export type D1Binding = {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<D1Result[]>;
};

export function openD1(binding: D1Binding): Database {
  const checked = (result: D1Result) => {
    if (!result.success) throw Error('D1 query failed');
    return { rows: result.results ?? [], changes: result.meta.changes };
  };
  return statements({
    query: async (sql, values) =>
      checked(
        await binding
          .prepare(sql)
          .bind(...values)
          .all(),
      ),
    transaction: async (list) => {
      if (!list.length) return [];
      const results = await binding.batch(
        list.map((s) => binding.prepare(s.sql).bind(...s.values)),
      );
      return results.map((result) => ({
        meta: { changes: checked(result).changes },
      }));
    },
  });
}
