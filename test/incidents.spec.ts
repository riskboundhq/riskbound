import { createHash, createPublicKey, verify } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { canonicalJson } from '../src/common/hash';
import { rowsOf } from '../src/db/rows';
import { httpCall, REFUND, useApi } from './api-harness';

// Incidents (docs/adr/0050): the decisions, losses, costs and notes of
// something that went wrong, kept together and exported as one signed file.

const h = useApi({ edition: () => null });

type Method = 'GET' | 'POST' | 'PUT';
const asAdmin = (method: Method, path: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key: h.adminKey, body });
const events = async (type: string) =>
  rowsOf<{ payload: Record<string, unknown> }>(
    await h.db.execute(sql`select payload from events where type = ${type} order by seq`),
  );

async function decide(amount = 4_000): Promise<string> {
  const res = await httpCall(h.baseUrl, 'POST', '/v1/decisions', {
    key: h.agentKey,
    body: { agent: 'support-bot', tool: 'refund', params: REFUND(amount) },
  });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

describe('an incident', () => {
  let id = '';
  let first = '';
  let second = '';

  it('is opened from the decisions it is about', async () => {
    first = await decide();
    const res = await asAdmin('POST', '/v1/incidents', {
      title: 'A refund went to the wrong customer',
      summary: 'Found by support on Tuesday.',
      decision_ids: [first],
      actor: 'Ada',
    });
    expect(res.status).toBe(201);
    id = res.body.id;
    expect(res.body).toMatchObject({ status: 'open', openedBy: 'Ada' });
    expect(res.body.timeline).toHaveLength(1);
    expect(res.body.timeline[0].decision).toMatchObject({
      id: first,
      tool: 'refund',
      outcome: 'allow',
      exposure: ['money'],
    });
    // A person's words stay out of the signed record.
    const opened = (await events('incident.opened')).at(-1)!;
    expect(opened.payload).toMatchObject({ incident_id: id, decision_ids: [first] });
    expect(JSON.stringify(opened.payload)).not.toContain('wrong customer');
    expect(JSON.stringify(opened.payload)).not.toContain('Tuesday');
  });

  it("refuses a decision that is not this organisation's", async () => {
    const res = await asAdmin('POST', '/v1/incidents', {
      title: 'Not ours',
      decision_ids: ['00000000-0000-4000-8000-000000000000'],
    });
    expect(res.status).toBe(404);
  });

  it('takes more decisions, a recorded loss, a cost and a note, in order', async () => {
    second = await decide(6_000);
    const loss = await asAdmin('POST', '/v1/losses', {
      decision_id: first,
      kind: 'wrong_recipient',
      amount_minor: 4_000,
      recovered_minor: 1_000,
      currency: 'USD',
    });
    expect(loss.status).toBe(201);
    const add = (body: unknown) => asAdmin('POST', `/v1/incidents/${id}/items`, body);
    expect((await add({ kind: 'decision', decision_id: second })).status).toBe(200);
    expect((await add({ kind: 'loss', loss_id: loss.body.id })).status).toBe(200);
    expect(
      (
        await add({
          kind: 'cost',
          cost_kind: 'response',
          amount_minor: 25_000,
          currency: 'usd',
          text: 'Outside counsel, two hours',
        })
      ).status,
    ).toBe(200);
    const res = await add({ kind: 'note', text: 'Customer told on Wednesday.' });
    expect(res.body.timeline.map((t: { kind: string }) => t.kind)).toEqual([
      'decision',
      'decision',
      'loss',
      'cost',
      'note',
    ]);
    // Totals by currency: what was lost, what came back, what it cost.
    expect(res.body.totals).toEqual([
      { currency: 'USD', lostMinor: 4_000, recoveredMinor: 1_000, costMinor: 25_000 },
    ]);
    // The same decision or loss is not added twice.
    expect((await add({ kind: 'decision', decision_id: second })).status).toBe(409);
    expect((await add({ kind: 'loss', loss_id: loss.body.id })).status).toBe(409);
    // What was added is recorded by kind and id, never the words or the amount.
    const added = (await events('incident.item_added')).map((e) => e.payload);
    expect(added.map((p) => p.kind)).toEqual(['decision', 'loss', 'cost', 'note']);
    expect(JSON.stringify(added)).not.toContain('counsel');
    expect(JSON.stringify(added)).not.toContain('25000');
  });

  it('is listed with what it holds', async () => {
    const res = await asAdmin('GET', '/v1/incidents?status=open');
    expect(res.body.incidents).toHaveLength(1);
    expect(res.body.incidents[0]).toMatchObject({
      id,
      decisions: 2,
      losses: 1,
      costs: 1,
      notes: 1,
    });
  });

  it('exports one signed file with every signed event about its decisions', async () => {
    const res = await asAdmin('GET', `/v1/incidents/${id}/pack`);
    expect(res.status).toBe(200);
    const { signature, ...body } = res.body;
    expect(body).toMatchObject({ format: 'riskbound-incident-pack', version: '1' });
    // Each decision's own events are in it, and none about anything else.
    const about = new Set(body.events.map((e: { decision_id: string }) => e.decision_id));
    expect([...about].sort()).toEqual([first, second].sort());
    expect(body.events.every((e: { signature: string | null }) => e.signature)).toBe(
      true,
    );
    // The file is signed whole.
    const digest = createHash('sha256').update(canonicalJson(body), 'utf8').digest();
    expect(digest.toString('hex')).toBe(signature.digestSha256);
    expect(
      verify(
        null,
        digest,
        createPublicKey(signature.publicKeyPem),
        Buffer.from(signature.signature, 'base64'),
      ),
    ).toBe(true);
  });

  it('is closed, takes nothing more, and can be reopened', async () => {
    const closed = await asAdmin('POST', `/v1/incidents/${id}/close`, { actor: 'Ada' });
    expect(closed.body).toMatchObject({ status: 'closed', closedBy: 'Ada' });
    const add = await asAdmin('POST', `/v1/incidents/${id}/items`, {
      kind: 'note',
      text: 'Too late.',
    });
    expect(add.status).toBe(409);
    const reopened = await asAdmin('POST', `/v1/incidents/${id}/reopen`, {});
    expect(reopened.body).toMatchObject({ status: 'open', closedAt: null });
    expect(await events('incident.closed')).toHaveLength(1);
    expect(await events('incident.reopened')).toHaveLength(1);
  });

  it('is for admins: an agent key reads none of it', async () => {
    const res = await httpCall(h.baseUrl, 'GET', '/v1/incidents', { key: h.agentKey });
    expect(res.status).toBe(403);
  });
});
