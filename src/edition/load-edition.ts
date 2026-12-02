import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EnterpriseEdition } from './edition';
import type { EditionGate } from './edition-gate';

// Where ee/ sits next to this file. In the source tree this file is
// src/edition/load-edition.ts and ee/ is ../../ee. In a build it is
// dist/src/edition/load-edition.js and the compiled ee/ is dist/ee. The
// same relative path works for both.
const ENTRY_DIR = path.resolve(__dirname, '../../ee/src');

// Finds the ee/ entry point, compiled or source. Null when ee/ is not in
// this build, as in the Community build.
export function enterpriseEntry(dir = ENTRY_DIR): string | null {
  for (const file of ['index.js', 'index.ts']) {
    const candidate = path.join(dir, file);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

// Loads the Enterprise edition when the gate allows it. Community code never
// imports ee/: this is the only door, and it is a runtime import of a path,
// so the Community build compiles with ee/ deleted.
//
// Fails closed: if the gate says Enterprise but ee/ is missing or broken,
// this throws and the server does not start. It never falls back to
// Community quietly, because an operator who turned Enterprise on expects
// its protections.
export async function loadEdition(
  gate: EditionGate,
  entry: string | null = enterpriseEntry(),
): Promise<EnterpriseEdition | null> {
  const decision = gate.decide();
  if (!decision.enterprise) {
    console.warn(`Riskbound Community edition (${decision.reason})`);
    return null;
  }
  if (!entry) {
    throw new Error(
      `${decision.reason}, but this build has no ee/ folder. Build from a tree with ee/, or turn Enterprise off`,
    );
  }
  // Source files go through the test runner's loader. Compiled files are
  // imported by file URL, which Node needs for an absolute path.
  const specifier = entry.endsWith('.ts') ? entry : pathToFileURL(entry).href;
  const mod = (await import(specifier)) as {
    createEnterpriseEdition?: () => EnterpriseEdition;
    default?: { createEnterpriseEdition?: () => EnterpriseEdition };
  };
  const create = mod.createEnterpriseEdition ?? mod.default?.createEnterpriseEdition;
  if (typeof create !== 'function') {
    throw new Error(`${entry} does not export createEnterpriseEdition`);
  }
  const edition = create();
  console.warn(
    `Riskbound Enterprise edition (${decision.reason}): ${edition.features.join(', ')}`,
  );
  return edition;
}
