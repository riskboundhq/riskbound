// A time as the API writes it: ISO 8601 in UTC. The database driver hands
// back a Date from a table and a string from a function, so both are taken.
export function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

export function isoOrNull(value: Date | string | null): string | null {
  return value === null ? null : iso(value);
}
