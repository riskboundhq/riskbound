// The rows of a raw `db.execute`. Both drivers in use (node-postgres in the
// app, PGlite in tests) return them under `rows`.
export function rowsOf<T>(result: unknown): T[] {
  return (result as { rows: T[] }).rows;
}
