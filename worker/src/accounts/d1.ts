// The part of D1 the accounts use. Spelled out here so the tests can run it on Node's SQLite
// without the Workers types.
export interface Statement {
  bind(...values: (string | number | null)[]): Statement;
  first<T>(column: string): Promise<T | null>;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface Database {
  prepare(sql: string): Statement;
  /** Runs them in order as one transaction. */
  batch(statements: Statement[]): Promise<unknown>;
}
