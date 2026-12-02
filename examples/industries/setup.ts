// One-time setup for this example, on a local Riskbound.
//
// Registers the three agents, makes the marketplace, food-delivery and
// ride-hailing templates the tenant's live policy, and makes one agent key.
// The live policy is replaced, so run it on a local or demo tenant only.
//
//   RISKBOUND_ADMIN_KEY=rb_admin_... npm run setup
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENTS, TEMPLATES } from './scenarios.ts';

const adminKey = process.env.RISKBOUND_ADMIN_KEY;
if (!adminKey) throw new Error('Set RISKBOUND_ADMIN_KEY to an admin key');
const baseUrl = process.env.RISKBOUND_URL ?? 'http://localhost:8200';

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${adminKey}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  return { status: res.status, json };
}

for (const agent of AGENTS) {
  const res = await call('POST', '/v1/agents', {
    key: agent.key,
    name: agent.name,
    daily_spend_cap_minor: agent.dailyCapMinor,
    rate_per_minute: 60,
  });
  if (res.status === 409) console.log(`agent ${agent.key}: already registered`);
  else if (res.status >= 300) throw new Error(`agent ${agent.key}: ${res.status} ${JSON.stringify(res.json)}`);
  else console.log(`agent ${agent.key}: registered`);
}

const policiesDir = join(import.meta.dirname, '..', '..', 'policies');
const source = TEMPLATES.map((t) => readFileSync(join(policiesDir, t, `${t}.cedar`), 'utf8')).join('\n');
const created = await call('POST', '/v1/policies', {
  source,
  note: `industries example: ${TEMPLATES.join(', ')}`,
});
if (created.status >= 300) throw new Error(`policy: ${created.status} ${JSON.stringify(created.json)}`);
const version = created.json.version;
const activated = await call('POST', `/v1/policies/${version}/activate`, { actor: 'industries example' });
if (activated.status >= 300) throw new Error(`activate: ${activated.status} ${JSON.stringify(activated.json)}`);
console.log(`policy version ${version}: live`);

const key = await call('POST', '/v1/keys', { name: 'industries example', role: 'agent' });
if (key.status >= 300) throw new Error(`key: ${key.status} ${JSON.stringify(key.json)}`);
console.log('\nAgent key, shown once. Run the example with it:\n');
console.log(`  RISKBOUND_API_KEY=${key.json.key} npm start`);
