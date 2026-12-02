// Where the tests point, and the tenant they use.
//
// Local (the default): src/run.ts starts the stack on this machine.
// The setup test creates a fresh tenant with the create-tenant command.
//
// Remote (staging, later): set E2E_API_URL and E2E_ADMIN_KEY. No stack is
// started, and the tests that need docker compose on the same machine
// (create-tenant, the gateway) are skipped. See README.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_PORT, PUBLIC_KEY_FILE, RUN_DIR } from './stack';

// Local unless an API URL is given. `npm test` after `npm run stack:up`
// counts as local too.
export const isLocal = !process.env.E2E_API_URL;

export const apiUrl = (
  process.env.E2E_API_URL ?? `http://127.0.0.1:${API_PORT}`
).replace(/\/+$/, '');

// The public key that checks the evidence. Locally the run writes it. For
// staging, pass the one evidence-keygen printed when the key was made: it
// must come from somewhere you trust, never from the export itself.
export function evidencePublicKeyFile(): string | null {
  if (isLocal) return PUBLIC_KEY_FILE;
  const given = process.env.E2E_EVIDENCE_PUBLIC_KEY;
  if (!given) return null;
  if (given.includes('-----BEGIN')) {
    mkdirSync(RUN_DIR, { recursive: true });
    const file = join(RUN_DIR, 'evidence-public-given.pem');
    writeFileSync(file, given.trim() + '\n');
    return file;
  }
  return given;
}

export interface Tenant {
  tenantId: string;
  adminKey: string;
  // The agent's own key, made with POST /v1/keys by the setup project.
  agentKey: string;
  // Unique per run, so a run against a long-lived tenant (staging) does
  // not collide with an earlier one.
  runId: string;
  agent: string;
}

const TENANT_FILE = join(RUN_DIR, 'tenant.json');

export function saveTenant(t: Tenant): void {
  mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(TENANT_FILE, JSON.stringify(t, null, 2), { mode: 0o600 });
}

export function tenant(): Tenant {
  if (!existsSync(TENANT_FILE)) {
    throw new Error('No tenant yet: the setup project must run first');
  }
  return JSON.parse(readFileSync(TENANT_FILE, 'utf8')) as Tenant;
}
