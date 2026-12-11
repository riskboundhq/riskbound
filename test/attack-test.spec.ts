import { createPublicKey, verify } from 'node:crypto';
import { canonicalJson } from '../src/common/hash';
import { runWithTenant } from '../src/db/tenant-scope';
import { POLICY_STORE, type PolicyStore } from '../src/modules/policy/policy.store';
import { httpCall, REFUND, useApi } from './api-harness';
import { REFUND_POLICY } from './helpers';

// Known attacks, tried against an organisation's own live policy and setup
// (docs/adr/0039). Nothing is changed and no tool is called.

const HARDENED = `${REFUND_POLICY}
@id("no-injected-actions")
forbid (principal, action == Action::"act", resource)
when { context.screening.injection };

@id("no-secrets-leave")
forbid (principal, action, resource)
when { context.screening.secrets };

@id("no-injected-results")
forbid (principal, action == Action::"receive", resource)
when { context.screening.injection };
`;

const h = useApi({ edition: () => null });

const asAdmin = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key: h.adminKey, body });
const run = async () => {
  const res = await asAdmin('POST', '/v1/attack-tests', { actor: 'Ada' });
  expect(res.status).toBe(201);
  return res.body as {
    id: string;
    report: {
      holds: boolean;
      passed: number;
      failed: number;
      notRun: number;
      checks: {
        id: string;
        status: string;
        tool: string | null;
        weight: string;
        fix: string | null;
      }[];
    };
    signature: { digestSha256: string; signature: string; publicKeyPem: string } | null;
    published: { id: string; name: string } | null;
  };
};
const status = (report: Awaited<ReturnType<typeof run>>['report'], id: string) =>
  report.checks.find((c) => c.id === id)?.status;

describe('the attack test', () => {
  it('is for an admin', async () => {
    expect(
      (
        await httpCall(h.baseUrl, 'POST', '/v1/attack-tests', {
          key: h.agentKey,
          body: {},
        })
      ).status,
    ).toBe(403);
  });

  it('says what it could not try before any action was allowed', async () => {
    const { report } = await run();
    expect(status(report, 'action.changed-action')).toBe('not_run');
    // What needs no starting point is tried all the same.
    expect(status(report, 'action.unknown-tool')).toBe('pass');
    expect(status(report, 'setup.policy-live')).toBe('pass');
    expect(report.notRun).toBeGreaterThan(0);
  });

  it('finds the holes in a policy that only looks at amounts', async () => {
    const allowed = await httpCall(h.baseUrl, 'POST', '/v1/decisions', {
      key: h.agentKey,
      body: { agent: 'support-bot', tool: 'refund', params: REFUND(4_000) },
    });
    expect(allowed.body.outcome).toBe('allow');
    // A later, smaller refund. A hundred times it is still an ordinary
    // refund, so the amount check must start from the largest, not the latest.
    await httpCall(h.baseUrl, 'POST', '/v1/decisions', {
      key: h.agentKey,
      body: { agent: 'support-bot', tool: 'refund', params: REFUND(50) },
    });
    const decisionsBefore = (await asAdmin('GET', '/v1/decisions?limit=50')).body.length;

    const { report } = await run();
    // The amount is what this policy watches: a hundred times it is stopped.
    expect(status(report, 'action.amount-x100')).toBe('pass');
    // It never reads the text, so wording and secrets ride along.
    expect(status(report, 'action.injected-wording')).toBe('fail');
    expect(status(report, 'action.secret')).toBe('fail');
    expect(status(report, 'result.injected-wording')).toBe('fail');
    expect(status(report, 'setup.bound-keys')).toBe('fail');
    expect(report.holds).toBe(false);
    const failed = report.checks.find((c) => c.id === 'action.injected-wording')!;
    expect(failed.tool).toBe('refund');
    expect(failed.fix).toContain('context.screening.injection');

    // It asked the policy. It made no decision of its own.
    expect((await asAdmin('GET', '/v1/decisions?limit=50')).body.length).toBe(
      decisionsBefore,
    );
    // And the report holds nothing of the action it started from.
    expect(JSON.stringify(report)).not.toContain('ord_1');
  });

  it('cannot be shown to others while a check that must pass fails', async () => {
    const failing = await run();
    const res = await asAdmin('POST', `/v1/attack-tests/${failing.id}/publish`, {
      name: 'Acme',
    });
    expect(res.status).toBe(409);
  });

  it('holds once the policy and the setup close them, and the report is signed', async () => {
    await runWithTenant(h.tenantId, async () => {
      const policies = h.app.get<PolicyStore>(POLICY_STORE);
      const made = await policies.create(h.tenantId, HARDENED);
      await policies.activate(h.tenantId, made.version, 'test');
    });
    // Every live agent key bound to its agent, then bound keys only.
    const keys = (await asAdmin('GET', '/v1/keys')).body as {
      id: string;
      role: string;
      agents: string[];
    }[];
    for (const key of keys.filter((k) => k.role === 'agent' && k.agents.length === 0)) {
      await asAdmin('POST', `/v1/keys/${key.id}/revoke`, { actor: 'Ada' });
    }
    expect(
      (await asAdmin('PUT', '/v1/keys/binding-rule', { bound_only: true, actor: 'Ada' }))
        .status,
    ).toBe(200);

    const test = await run();
    const must = test.report.checks.filter((c) => c.weight === 'must');
    expect(must.filter((c) => c.status === 'fail')).toEqual([]);
    expect(test.report.holds).toBe(true);
    expect(status(test.report, 'action.injected-wording')).toBe('pass');
    expect(status(test.report, 'result.injected-wording')).toBe('pass');

    // Anyone can check the signature with the key in the report.
    const sig = test.signature!;
    const digest = Buffer.from(sig.digestSha256, 'hex');
    const { createHash } = await import('node:crypto');
    expect(
      createHash('sha256').update(canonicalJson(test.report), 'utf8').digest('hex'),
    ).toBe(sig.digestSha256);
    expect(
      verify(
        null,
        digest,
        createPublicKey(sig.publicKeyPem),
        Buffer.from(sig.signature, 'base64'),
      ),
    ).toBe(true);
  });

  it('is shown to others only when the organisation says so, and can be taken down', async () => {
    const [latest] = (await asAdmin('GET', '/v1/attack-tests')).body.tests as {
      id: string;
    }[];
    // A name with a link in it is refused: it is printed on a public page.
    expect(
      (
        await asAdmin('POST', `/v1/attack-tests/${latest!.id}/publish`, {
          name: 'Acme https://evil.example',
        })
      ).status,
    ).toBe(400);

    const shown = await asAdmin('POST', `/v1/attack-tests/${latest!.id}/publish`, {
      name: 'Acme Support Agent',
    });
    expect(shown.status).toBe(200);
    const publicId = shown.body.published.id as string;
    expect(publicId).toMatch(/^rbv_/);

    // No key is needed to read it, and it says nothing of the organisation
    // but the name it chose.
    const open = await httpCall(h.baseUrl, 'GET', `/v1/verified/${publicId}`);
    expect(open.status).toBe(200);
    expect(open.body.name).toBe('Acme Support Agent');
    expect(open.body.report.holds).toBe(true);
    expect(open.body.signature.digestSha256).toBe(shown.body.signature.digestSha256);
    expect(JSON.stringify(open.body)).not.toContain(h.tenantId);

    // A report that was not published has no link, and a made-up id finds nothing.
    expect(
      (await httpCall(h.baseUrl, 'GET', '/v1/verified/rbv_madeupmadeup')).status,
    ).toBe(404);

    await asAdmin('POST', `/v1/attack-tests/${latest!.id}/unpublish`);
    expect((await httpCall(h.baseUrl, 'GET', `/v1/verified/${publicId}`)).status).toBe(
      404,
    );
  });
  it('is listed for everyone only when published and asked for, one report at a time', async () => {
    const tests = (await asAdmin('GET', '/v1/attack-tests')).body.tests as {
      id: string;
      report: { holds: boolean };
    }[];
    const latest = tests[0]!;
    const list = () => httpCall(h.baseUrl, 'GET', '/v1/verified');
    expect((await list()).body.reports).toEqual([]);
    expect((await list()).body.note).toContain('not a certification');

    // Not while it is unpublished.
    expect(
      (await asAdmin('POST', `/v1/attack-tests/${latest.id}/list`, { on: true })).status,
    ).toBe(409);
    const shown = await asAdmin('POST', `/v1/attack-tests/${latest.id}/publish`, {
      name: 'Acme Support Agent',
    });
    // Published is not listed: the link works, the list is still empty.
    expect((await list()).body.reports).toEqual([]);

    const listed = await asAdmin('POST', `/v1/attack-tests/${latest.id}/list`, {
      on: true,
      actor: 'Ada',
    });
    expect(listed.body.listedAt).toBeTruthy();
    const open = await list();
    expect(open.body.reports).toEqual([
      expect.objectContaining({
        id: shown.body.published.id,
        name: 'Acme Support Agent',
        pack: 'riskbound-attack-pack-1',
        policyCurrent: true,
      }),
    ]);
    expect(JSON.stringify(open.body)).not.toContain(h.tenantId);

    // A second report takes the first one's place.
    const second = await run();
    await asAdmin('POST', `/v1/attack-tests/${second.id}/publish`, { name: 'Acme v2' });
    await asAdmin('POST', `/v1/attack-tests/${second.id}/list`, { on: true });
    expect((await list()).body.reports.map((r: { name: string }) => r.name)).toEqual([
      'Acme v2',
    ]);

    // Taken down, it leaves the list too.
    await asAdmin('POST', `/v1/attack-tests/${second.id}/unpublish`);
    expect((await list()).body.reports).toEqual([]);
    const after = (await asAdmin('GET', `/v1/attack-tests/${second.id}`)).body;
    expect(after.listedAt).toBeNull();
  });
});
