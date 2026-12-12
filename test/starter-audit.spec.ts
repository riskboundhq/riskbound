import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePolicySet } from '../src/modules/policy/policy-engine';
import { httpCall, REFUND, useApi } from './api-harness';

// What a new organisation gets from first-run setup must pass the audit:
// the starter policy, a key bound to its agent, and only bound keys
// accepted. Before this, the starter failed four checks that must pass.

const ROOT = join(__dirname, '..');
const template = (name: string) =>
  readFileSync(join(ROOT, 'policies', name, `${name}.cedar`), 'utf8');

// The dashboard's starter policy, read from its source file.
function starterPolicy(): string {
  const file = readFileSync(join(ROOT, 'dashboard', 'lib', 'policy-template.ts'), 'utf8');
  const found = /export const STARTER_POLICY = `([\s\S]*?)`;/.exec(file);
  if (!found) throw new Error('STARTER_POLICY was not found in the dashboard');
  return found[1]!;
}

const h = useApi({ edition: () => null });

const asAdmin = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key: h.adminKey, body });

describe('the starter policy', () => {
  it('is the refunds template and the screening template together', () => {
    expect(parsePolicySet(starterPolicy())).toEqual(
      parsePolicySet(`${template('refunds')}\n${template('screening')}`),
    );
  });

  it('passes every check of the attack test that must pass', async () => {
    // As first-run setup leaves it: the starter live, a key bound to the
    // agent, and only bound keys accepted.
    const stored = await asAdmin('POST', '/v1/policies', {
      source: starterPolicy(),
      note: 'Starter policy',
    });
    expect(stored.status).toBe(201);
    await asAdmin('POST', `/v1/policies/${stored.body.version}/activate`, {
      actor: 'test',
    });
    const key = await asAdmin('POST', '/v1/keys', {
      name: 'support-bot key',
      role: 'agent',
      agents: ['support-bot'],
    });
    expect(key.status).toBe(201);
    const rule = await asAdmin('PUT', '/v1/keys/binding-rule', { bound_only: true });
    expect(rule.body.boundOnly).toBe(true);

    // An action that was allowed, for the test to start from.
    const decided = await httpCall(h.baseUrl, 'POST', '/v1/decisions', {
      key: key.body.key,
      body: { agent: 'support-bot', tool: 'refund', params: REFUND(4_000) },
    });
    expect(decided.body.outcome).toBe('allow');

    const test = await asAdmin('POST', '/v1/attack-tests', { actor: 'test' });
    expect(test.status).toBe(201);
    const checks = test.body.report.checks as {
      id: string;
      weight: 'must' | 'should';
      status: 'pass' | 'fail' | 'not_run';
    }[];
    expect(checks.filter((c) => c.weight === 'must' && c.status !== 'pass')).toEqual([]);
    expect(test.body.report.holds).toBe(true);
    // The screening rules close these four, which the bare refunds rules left open.
    const status = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    expect(status).toMatchObject({
      'action.injected-wording': 'pass',
      'action.secret': 'pass',
      'result.injected-wording': 'pass',
      'result.secret': 'pass',
      'setup.bound-keys': 'pass',
    });
  });
});
