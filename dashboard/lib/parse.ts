// Checks on text a person typed or an address carried, shared by the pages
// and the actions.

// The shape of an id the backend makes.
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An agent's name as code uses it.
export const AGENT_NAME = /^[a-z0-9][a-z0-9_-]*$/;

// Money typed in whole units, such as "12.50" or "1,250", as minor units.
// Null for anything that is not a number of zero or more with at most two
// decimals.
export function parseMinor(text: string): number | null {
  const plain = text.trim().replace(/,/g, "");
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(plain)) return null;
  return Math.round(Number(plain) * 100);
}
