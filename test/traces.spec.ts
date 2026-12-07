import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { decisions, events, runSteps, runs } from '../src/db/schema';
import type { Principal } from '../src/modules/auth/api-keys.service';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { cleanAttributes, runDigest } from '../src/modules/traces/steps';
import {
  MAX_STEPS_PER_RUN,
  TracesService,
  type StepInput,
} from '../src/modules/traces/traces.service';
import { setup, type Setup, type SwitchableSigner } from './helpers';

// Traces (docs/adr/0029): the steps of a run as reported, tied to its
// decisions, and sealed in the evidence log when the run ends.

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

const agentKey = (t: Setup): Principal => ({
  tenantId: t.tenantId,
  keyId: '11111111-1111-4111-8111-111111111111',
  role: 'agent',
  agents: [],
});

const traces = (t: Setup) =>
  new TracesService(t.appDb, t.eventLog, new InMemoryRateLimiter(t.clock), t.clock);

let counter = 0;
const stepId = () => (++counter).toString(16).padStart(16, '0');

const step = (t: Setup, seq: number, extra: Partial<StepInput> = {}): StepInput => ({
  id: stepId(),
  seq,
  kind: 'tool',
  name: 'refund',
  status: 'ok',
  startedAt: new Date(t.clock().getTime() + seq * 1000),
  endedAt: new Date(t.clock().getTime() + seq * 1000 + 250),
  ...extra,
});

const newRun = (t: Setup, name: string | null = 'ticket-8812') => ({
  id: randomUUID(),
  agent: 'support-bot',
  name,
  startedAt: t.clock(),
});

describe('what a step may carry', () => {
  it('keeps only the allowed attributes, of the right kind', () => {
    expect(
      cleanAttributes({
        model: 'claude',
        input_tokens: 1200,
        output_tokens: -1,
        doc_count: '3',
        prompt: 'Tell me everything about the customer',
        tool: 'x'.repeat(121),
      }),
    ).toEqual({ attrs: { model: 'claude', input_tokens: 1200 }, dropped: 4 });
  });

  it('gives the same digest whatever order the steps arrive in', () => {
    const header = {
      id: randomUUID(),
      agent: 'support-bot',
      name: null,
      status: 'ok' as const,
      startedAt: new Date('2026-12-01T10:00:00Z'),
      endedAt: new Date('2026-12-01T10:00:05Z'),
    };
    const make = (id: string, seq: number) => ({
      id,
      parentId: null,
      seq,
      kind: 'tool' as const,
      name: 'refund',
      status: 'ok' as const,
      startedAt: header.startedAt,
      endedAt: header.endedAt,
      attrs: {},
      io: [],
      source: 'sdk' as const,
      apiKeyId: '11111111-1111-4111-8111-111111111111',
    });
    const a = make('000000000000000a', 1);
    const b = make('000000000000000b', 2);
    const one = runDigest(header, [a, b], ['d2', 'd1']);
    expect(runDigest(header, [b, a], ['d1', 'd2'])).toBe(one);
    expect(runDigest(header, [a, { ...b, name: 'payout' }], ['d1', 'd2'])).not.toBe(one);
    expect(runDigest(header, [a, b], ['d1'])).not.toBe(one);
  });
});

describe('recording a run', () => {
  it('stores steps, ties decisions to the run and shows both in order', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    const search = step(t, 1, {
      kind: 'retrieval',
      name: 'kb_search',
      attrs: { doc_count: 3 },
      io: [{ name: 'query', chars: 24, sha256: sha('where is my refund') }],
    });
    const act = step(t, 2, { parentId: search.id });

    const first = await service.ingest(
      t.tenantId,
      { run, steps: [search, act] },
      agentKey(t),
    );
    expect(first).toMatchObject({
      accepted: 2,
      duplicates: 0,
      rejected: [],
      run: { id: run.id, status: 'open', digest: null },
    });

    const d = await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 4_000, currency: 'USD' },
      runId: run.id,
      stepId: act.id,
    });

    const view = await service.get(t.tenantId, run.id);
    expect(view.run).toMatchObject({
      agent: 'support-bot',
      name: 'ticket-8812',
      steps: 2,
    });
    expect(view.steps.map((s) => s.name)).toEqual(['kb_search', 'refund']);
    expect(view.steps[0]).toMatchObject({
      kind: 'retrieval',
      attrs: { doc_count: 3 },
      io: [{ name: 'query', chars: 24 }],
      source: 'sdk',
    });
    expect(view.decisions).toMatchObject([
      { id: d.id, stepId: act.id, outcome: 'allow', reasons: ['refund-small'] },
    ]);

    // The decision's signed event names the run.
    const [made] = await t.db.select().from(events).where(eq(events.decisionId, d.id));
    expect(made!.payload).toMatchObject({ run_id: run.id, step_id: act.id });

    const [listed] = await service.list(t.tenantId, { limit: 10 });
    expect(listed).toMatchObject({ id: run.id, steps: 2, decisions: { allow: 1 } });
  });

  it('is safe to send twice', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    const steps = [step(t, 1), step(t, 2)];
    await service.ingest(t.tenantId, { run, steps }, agentKey(t));
    const again = await service.ingest(
      t.tenantId,
      { run, steps: [...steps, step(t, 3)] },
      agentKey(t),
    );
    expect(again).toMatchObject({ accepted: 1, duplicates: 2 });
    expect((await service.get(t.tenantId, run.id)).run!.steps).toBe(3);
  });

  it('never changes a step that was already stored', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    const original = step(t, 1, { name: 'refund' });
    await service.ingest(t.tenantId, { run, steps: [original] }, agentKey(t));
    await service.ingest(
      t.tenantId,
      { run, steps: [{ ...original, name: 'something_else' }] },
      agentKey(t),
    );
    expect((await service.get(t.tenantId, run.id)).steps[0]!.name).toBe('refund');
  });

  it('refuses steps that end before they start, and a run that is full', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    const backwards = step(t, 1);
    backwards.endedAt = new Date(backwards.startedAt.getTime() - 1);
    const res = await service.ingest(
      t.tenantId,
      { run, steps: [backwards] },
      agentKey(t),
    );
    expect(res.rejected).toEqual([{ id: backwards.id, reason: 'ends_before_it_starts' }]);

    await t.db
      .update(runs)
      .set({ stepCount: MAX_STEPS_PER_RUN })
      .where(and(eq(runs.tenantId, t.tenantId), eq(runs.id, run.id)));
    const full = await service.ingest(
      t.tenantId,
      { run, steps: [step(t, 2)] },
      agentKey(t),
    );
    expect(full).toMatchObject({ accepted: 0, rejected: [{ reason: 'run_full' }] });
  });

  it('keeps a run with the agent that started it', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    await service.ingest(t.tenantId, { run, steps: [step(t, 1)] }, agentKey(t));
    await expect(
      service.ingest(
        t.tenantId,
        { run: { ...run, agent: 'billing-bot' }, steps: [step(t, 2)] },
        agentKey(t),
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('lets a gateway key write only for the agents it is bound to', async () => {
    const t = await setup();
    const service = traces(t);
    const { principal } = await t.gatewayCaller(['support-bot']);
    const run = newRun(t);
    await service.ingest(t.tenantId, { run, steps: [step(t, 1)] }, principal);
    expect((await service.get(t.tenantId, run.id)).steps[0]!.source).toBe('gateway');

    await expect(
      service.ingest(
        t.tenantId,
        { run: { ...newRun(t), agent: 'billing-bot' }, steps: [step(t, 1)] },
        principal,
      ),
    ).rejects.toMatchObject({ code: 'agent_not_bound' });
  });

  it('holds a caller to a rate, per key', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    for (let i = 0; i < 600; i++) {
      await service.ingest(t.tenantId, { run, steps: [] }, agentKey(t));
    }
    await expect(
      service.ingest(t.tenantId, { run, steps: [] }, agentKey(t)),
    ).rejects.toMatchObject({ status: 429 });
    // Another key, and the next minute, are not held back.
    await service.ingest(
      t.tenantId,
      { run, steps: [] },
      { ...agentKey(t), keyId: '22222222-2222-4222-8222-222222222222' },
    );
    t.advance(61);
    await service.ingest(t.tenantId, { run, steps: [] }, agentKey(t));
  });

  it('shows the decisions of a run whose steps never arrived', async () => {
    const t = await setup();
    const runId = randomUUID();
    const d = await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 4_000, currency: 'USD' },
      runId,
    });
    const view = await traces(t).get(t.tenantId, runId);
    expect(view.run).toBeNull();
    expect(view.steps).toEqual([]);
    expect(view.decisions).toMatchObject([{ id: d.id }]);
    await expect(traces(t).get(t.tenantId, randomUUID())).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('sealing a run', () => {
  async function closedRun(t: Setup) {
    const service = traces(t);
    const run = newRun(t);
    const act = step(t, 1);
    await service.ingest(t.tenantId, { run, steps: [act] }, agentKey(t));
    const d = await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 4_000, currency: 'USD' },
      runId: run.id,
      stepId: act.id,
    });
    t.advance(5);
    const ended = await service.end(t.tenantId, run.id, 'ok', agentKey(t));
    return { service, run, act, d, ended };
  }

  it('writes one signed run.closed event with the digest', async () => {
    const t = await setup();
    const { service, run, d, ended } = await closedRun(t);
    expect(ended).toMatchObject({
      status: 'ok',
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });

    const closed = (await t.db.select().from(events)).filter(
      (e) => e.type === 'run.closed',
    );
    expect(closed).toHaveLength(1);
    expect(closed[0]!.signature).toBeTruthy();
    expect(closed[0]!.payload).toMatchObject({
      run_id: run.id,
      agent: 'support-bot',
      status: 'ok',
      steps: 1,
      decision_ids: [d.id],
      digest: ended.digest,
    });
    expect((await t.evidence.verify(t.tenantId)).ok).toBe(true);
    expect(await service.verify(t.tenantId, run.id)).toMatchObject({
      sealed: true,
      ok: true,
      problem: null,
    });
  });

  it('gives the same digest when asked to end again, and writes no second event', async () => {
    const t = await setup();
    const { service, run, ended } = await closedRun(t);
    const again = await service.end(t.tenantId, run.id, 'error', agentKey(t));
    expect(again).toEqual(ended);
    const closed = (await t.db.select().from(events)).filter(
      (e) => e.type === 'run.closed',
    );
    expect(closed).toHaveLength(1);
  });

  it('refuses steps after the run is closed', async () => {
    const t = await setup();
    const { service, run } = await closedRun(t);
    const late = step(t, 9);
    const res = await service.ingest(t.tenantId, { run, steps: [late] }, agentKey(t));
    expect(res).toMatchObject({
      accepted: 0,
      rejected: [{ id: late.id, reason: 'run_closed' }],
      run: { status: 'ok' },
    });
  });

  it('closes in the same call as the last steps', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    const res = await service.ingest(
      t.tenantId,
      { run, steps: [step(t, 1), step(t, 2)], end: { status: 'error' } },
      agentKey(t),
    );
    expect(res).toMatchObject({ accepted: 2, run: { status: 'error' } });
    expect((await service.verify(t.tenantId, run.id)).ok).toBe(true);
  });

  it('notices a step changed behind its back', async () => {
    const t = await setup();
    const { service, run, act } = await closedRun(t);
    // Only the owner of the database can do this. The API cannot.
    await t.db
      .update(runSteps)
      .set({ name: 'payout' })
      .where(and(eq(runSteps.runId, run.id), eq(runSteps.id, act.id)));
    expect(await service.verify(t.tenantId, run.id)).toMatchObject({
      sealed: true,
      ok: false,
      problem: 'The steps stored now do not match what was sealed',
    });
  });

  it('says a run that is still open is not sealed', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    await service.ingest(t.tenantId, { run, steps: [step(t, 1)] }, agentKey(t));
    expect(await service.verify(t.tenantId, run.id)).toMatchObject({
      sealed: false,
      ok: false,
    });
  });

  it('does not close a run when the evidence log cannot sign', async () => {
    const t = await setup();
    const service = traces(t);
    const run = newRun(t);
    await service.ingest(t.tenantId, { run, steps: [step(t, 1)] }, agentKey(t));
    (t.signer as SwitchableSigner).failing = true;
    await expect(
      service.end(t.tenantId, run.id, 'ok', agentKey(t)),
    ).rejects.toMatchObject({
      code: 'evidence_unavailable',
    });
    (t.signer as SwitchableSigner).failing = false;
    expect((await service.get(t.tenantId, run.id)).run!.status).toBe('open');
  });
});

describe('a trace is a record, never an input', () => {
  it('decides the same with and without a run', async () => {
    const t = await setup();
    const params = { amount_minor: 30_000, currency: 'USD' };
    const plain = await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params,
    });
    const traced = await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params,
      runId: randomUUID(),
      stepId: stepId(),
    });
    expect(traced.outcome).toBe(plain.outcome);
    expect(traced.reasons).toEqual(plain.reasons);
    const [row] = await t.db.select().from(decisions).where(eq(decisions.id, plain.id));
    expect(row!.runId).toBeNull();
  });

  it("keeps one tenant's runs from another", async () => {
    const t = await setup();
    const other = await setup();
    const service = traces(t);
    const run = newRun(t);
    await service.ingest(t.tenantId, { run, steps: [step(t, 1)] }, agentKey(t));
    await expect(traces(other).get(other.tenantId, run.id)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(await traces(other).list(other.tenantId, { limit: 10 })).toEqual([]);
  });
});
