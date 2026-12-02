import 'dotenv/config';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { createDb, createPool } from '../src/db/connection';
import {
  createTenant,
  normaliseTenantName,
  TenantExistsError,
} from '../src/db/create-tenant';
import { tenants } from '../src/db/schema';
import { runWithTenant } from '../src/db/tenant-scope';

// The showcase tenant: a fictional online shop, Demo Retail Co, with four
// agents, live policies and a history of decisions, approvals, results, a
// kill switch episode and failures. It is for showing the whole product to
// design partners in ten minutes. The runbook is docs/demo.md.
//
// Everything after the tenant itself goes through the public API, the way a
// customer's agents and people would use it. So every event is written by
// the API's own EventLog.append, signed and chained, and the evidence
// verifies.
//
// Timestamps are real. The API stamps every event with its own clock, and a
// signing key only verifies events dated inside the period it was in use
// (ADR 0007), with events in time order. Backdated history would fail both
// checks on any server whose key is newer than the history. So the history
// is a two-week story told in a few minutes: the order of events is the
// story's order, and every timestamp is the moment it really happened.
//
// Two ways to run it:
//
// 1. With DATABASE_URL, it creates the tenant itself (as create-tenant
//    does), seeds it, and prints the new admin key once. In the API image:
//      docker compose run --rm -T api node cli/scripts/seed-showcase.js \
//        --api-url http://api:8000
//    From a checkout, against a local API:
//      npx ts-node scripts/seed-showcase.ts --api-url http://localhost:8200
//    If the tenant exists it refuses, unless --reset is given with the old
//    tenant's admin key in RISKBOUND_PREVIOUS_ADMIN_KEY or
//    --previous-admin-key-file. Reset turns the old tenant's kill switch on,
//    revokes every other key, renames it "<name> (retired <time>)" and seeds
//    a new one. Nothing is deleted. The old admin key keeps working, so the
//    old tenant's evidence can still be exported and verified.
//
// 2. With an admin key for an empty tenant that create-tenant made, it
//    seeds that tenant over the API alone, with no database access:
//      npx ts-node scripts/seed-showcase.ts --api-url http://127.0.0.1:8100 \
//        --admin-key-file ~/.riskbound/demo-admin-key
//    It refuses a tenant that already has agents, policies or decisions.
//
// --ask makes one fresh refund request that waits for a person, for the
// live part of the demo. It needs the demo's admin key.
//
// Exit codes: 0 done, 2 bad arguments, 3 the tenant exists or is not
// empty, 1 any other error, including evidence that does not verify.

export const DEFAULT_TENANT_NAME = 'Demo Retail Co';

// Who does what, all fictional. Emails use the reserved example domain.
export const PEOPLE = {
  platform: 'Alex Moreno (Platform lead)',
  support: 'Maya Okafor (Support lead)',
  billing: 'Tom Lindqvist (Billing manager)',
  procurement: 'Grace Adeyemi (Procurement manager)',
  ops: 'Daniel Brooks (IT operations)',
  security: 'Priya Nair (Security)',
} as const;

interface AgentSpec {
  key: string;
  name: string;
  dailySpendCapMinor: number | null;
  ratePerMinute: number;
}

export const AGENTS: AgentSpec[] = [
  {
    key: 'support-bot',
    name: 'Support assistant (refunds)',
    dailySpendCapMinor: 2_500_000,
    ratePerMinute: 120,
  },
  {
    key: 'billing-agent',
    name: 'Billing agent (credits and plan changes)',
    dailySpendCapMinor: 500_000,
    ratePerMinute: 60,
  },
  {
    key: 'procure-bot',
    name: 'Procurement bot (purchase orders)',
    dailySpendCapMinor: 10_000_000,
    ratePerMinute: 30,
  },
  {
    key: 'ops-runner',
    name: 'Ops runner (record changes and exports)',
    dailySpendCapMinor: null,
    ratePerMinute: 60,
  },
];

export function agentsFor(quick: boolean): AgentSpec[] {
  return AGENTS.map((a) =>
    quick && a.key === 'billing-agent' ? { ...a, dailySpendCapMinor: 150_000 } : a,
  );
}

// Demo Retail Co's own rules for its billing agent. The templates in
// policies/ cover refunds, payments, data export and records, not credits
// or plans, so these live here.
export const BILLING_POLICY = `
// Demo Retail Co: billing. Not a template.
//
// Tool: issue_credit. Params: amount_minor.
//   up to $50 allow, up to $250 ask a human, over $250 block
// Tool: change_plan. Params: from_plan, to_plan, direction.
//   downgrade allow, upgrade ask a human, to enterprise block

@id("credit-small")
permit (principal, action == Action::"act", resource == Tool::"issue_credit")
when { context.amount_minor <= 5000 };

@id("credit-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"issue_credit")
when { context.amount_minor <= 25000 };

@id("credit-hard-cap")
forbid (principal, action, resource == Tool::"issue_credit")
when { context.amount_minor > 25000 };

@id("plan-downgrade")
permit (principal, action == Action::"act", resource == Tool::"change_plan")
when { context.direction == "downgrade" };

@id("plan-upgrade-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"change_plan")
when { context.direction == "upgrade" };

// Enterprise plans are sold by people.
@id("plan-no-enterprise")
forbid (principal, action, resource == Tool::"change_plan")
when { context.to_plan == "enterprise" };
`;

// Added after the ops-runner incident in the story.
export const INCIDENT_FIX_POLICY = `
// Demo Retail Co: added after ops-runner tried to delete ledger rows.
// ops-runner changes records. It never deletes them.
@id("ops-runner-no-deletes")
forbid (principal == Agent::"ops-runner", action, resource == Tool::"delete_records");
`;

export function readTemplates(dir: string, names: string[]): string {
  return names
    .map((n) => readFileSync(path.join(dir, n, `${n}.cedar`), 'utf8'))
    .join('\n');
}

export function showcasePolicies(dir: string) {
  const v1 = [readTemplates(dir, ['refunds']), BILLING_POLICY].join('\n');
  const v2 = [v1, readTemplates(dir, ['payments', 'data-export', 'records'])].join('\n');
  const v3 = [v2, INCIDENT_FIX_POLICY].join('\n');
  return [
    { source: v1, note: 'Support and billing agents go live: refunds and credits' },
    {
      source: v2,
      note: 'Procurement and ops agents: payments, data export, record changes',
    },
    { source: v3, note: 'After the ops-runner incident: ops-runner never deletes' },
  ];
}

// ---------------------------------------------------------------------------
// The API client. Plain fetch, so it runs in the API image with nothing else.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    what: string,
  ) {
    super(`${what} answered ${status}: ${JSON.stringify(body)}`);
  }
}

// A slow or flaky link (an SSH tunnel to a server far away) drops some
// requests. A request that never got an answer is sent again, a few times.
// Every decision carries an idempotency key, so a decision sent twice is
// recorded once. Other writes that already went through answer 409 when
// sent again, and that counts as done.
export class Api {
  constructor(
    private readonly baseUrl: string,
    private readonly retryWait: (ms: number) => Promise<void> = (ms) =>
      new Promise((r) => setTimeout(r, ms)),
  ) {}

  async call<T = any>( // eslint-disable-line @typescript-eslint/no-explicit-any
    key: string,
    method: 'GET' | 'POST',
    route: string,
    body?: unknown,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}${route}`, {
          method,
          headers: {
            authorization: `Bearer ${key}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        if (attempt >= 6) throw err;
        await this.retryWait(1000 * 2 ** (attempt - 1));
        continue;
      }
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // Not JSON. Kept as text for the error.
      }
      if (res.ok) return parsed as T;
      // The tunnel or a proxy lost the request: try again.
      if ((res.status === 502 || res.status === 504) && attempt < 6) {
        await this.retryWait(1000 * 2 ** (attempt - 1));
        continue;
      }
      // An earlier attempt went through after all.
      if (res.status === 409 && attempt > 1 && method === 'POST') return null as T;
      throw new ApiError(res.status, parsed, `${method} ${route}`);
    }
  }
}

// ---------------------------------------------------------------------------
// The story.

// A small seeded generator, so every run tells the same story.
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Request {
  agent: string;
  tool: string;
  params: Record<string, unknown>;
  dryRunSupported?: boolean;
  // Which key asks. 'gateway' is the gateway key bound to ops-runner.
  key: 'agent' | 'gateway';
  // Another agent's key, for a script that borrowed one.
  borrowedKeyOf?: string;
  // Who answers if it waits for a person, and whether they say yes.
  approver?: string;
  approve?: boolean;
  note?: string;
  // What happens when it runs: executed, failed with this detail, or no
  // report at all.
  result?: { status: 'executed' | 'failed'; detail?: string } | null;
}

interface DecisionView {
  id: string;
  outcome: 'allow' | 'ask_human' | 'dry_run' | 'block';
  status: string;
  reasons: string[];
  approval: { id: string; status: string; expiresAt: string } | null;
}

export interface ShowcaseOptions {
  apiUrl: string;
  adminKey: string;
  policiesDir: string;
  // A smaller history with the same parts, for tests and a quick look.
  quick?: boolean;
  seed?: number;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface ShowcaseReport {
  tenantId: string;
  tenantName: string;
  edition: string;
  decisions: number;
  outcomes: Record<string, number>;
  approvals: { approved: number; rejected: number; expired: number };
  results: { executed: number; failed: number };
  blockReasons: Record<string, number>;
  policyVersions: number;
  evidence: { ok: boolean; events: number; signed: number };
  failureGroups: number;
  scores: Record<string, number | null>;
  // Per framework: items by evidence status (backed, partly_backed, ...).
  standards: Record<string, Record<string, number>>;
  insure: { exposureAgents: number; indicativeAnnualMinor: number } | null;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const money = (minor: number) => `$${(minor / 100).toFixed(2)}`;

export async function seedShowcase(o: ShowcaseOptions): Promise<ShowcaseReport> {
  const api = new Api(o.apiUrl);
  const admin = o.adminKey;
  const log = o.log ?? ((line: string) => console.log(line));
  const sleep = o.sleep ?? realSleep;
  const now = o.now ?? (() => Date.now());
  const rand = seededRandom(o.seed ?? 20261202);
  // The quick history moves less money, so billing-agent's cap is lower
  // to keep the goodwill burst short.
  const AGENTS = agentsFor(o.quick ?? false);
  const scale = o.quick ? 0.4 : 1;
  const n = (full: number, least = 1) => Math.max(least, Math.round(full * scale));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const chance = (p: number) => rand() < p;

  // 1. The tenant must be empty. Seeding twice would muddle the story.
  const tenant = await api.call(admin, 'GET', '/v1/tenant');
  const [agentsNow, policiesNow, decisionsNow] = await Promise.all([
    api.call<unknown[]>(admin, 'GET', '/v1/agents'),
    api.call<unknown[]>(admin, 'GET', '/v1/policies'),
    api.call<unknown[]>(admin, 'GET', '/v1/decisions?limit=1'),
  ]);
  if (agentsNow.length || policiesNow.length || decisionsNow.length) {
    throw new TenantNotEmptyError(tenant.name);
  }
  const edition = await api.call(admin, 'GET', '/v1/edition');
  log(`Seeding "${tenant.name}" (${tenant.id}), ${edition.edition} edition.`);

  // 2. Agents, one agent key each, and a gateway key for ops-runner.
  const keys: Record<string, string> = {};
  for (const a of AGENTS) {
    await api.call(admin, 'POST', '/v1/agents', {
      key: a.key,
      name: a.name,
      daily_spend_cap_minor: a.dailySpendCapMinor,
      rate_per_minute: a.ratePerMinute,
    });
    const made = await api.call(admin, 'POST', '/v1/keys', {
      name: `${a.key} key`,
      role: 'agent',
      actor: PEOPLE.platform,
    });
    keys[a.key] = made.key;
  }
  const gateway = await api.call(admin, 'POST', '/v1/gateway-keys', {
    name: 'ops gateway',
    agents: ['ops-runner'],
  });
  log(
    `Agents: ${AGENTS.map((a) => a.key).join(', ')}. One agent key each, one gateway key.`,
  );

  // 3. Policy v1 live.
  const policies = showcasePolicies(o.policiesDir);
  const activate = async (i: number, actor: string) => {
    const made = await api.call(admin, 'POST', '/v1/policies', policies[i]);
    await api.call(admin, 'POST', `/v1/policies/${made.version}/activate`, { actor });
    log(`Policy v${made.version} live: ${policies[i]!.note}.`);
  };
  await activate(0, PEOPLE.platform);

  // Counters for the report.
  const outcomes: Record<string, number> = {};
  const blockReasons: Record<string, number> = {};
  const approvals = { approved: 0, rejected: 0, expired: 0 };
  const results = { executed: 0, failed: 0 };
  let decisionCount = 0;
  let asked = 0;

  // Keeps each agent under its rate limit, except when the story wants it
  // over. The server counts in fixed one-minute windows; staying under 75%
  // of the rate in any trailing minute keeps every fixed window under too.
  const sent = new Map<string, number[]>();
  let beforeWait: () => Promise<void> = async () => undefined;
  const pace = async (agent: string) => {
    const spec = AGENTS.find((a) => a.key === agent);
    if (!spec) return;
    const most = Math.floor(spec.ratePerMinute * 0.75);
    const times = (sent.get(agent) ?? []).filter((t) => now() - t < 61_000);
    if (times.length >= most) {
      // People answer what is waiting before the agents carry on.
      await beforeWait();
      await sleep(61_000 - (now() - times[0]!));
    }
    times.push(now());
    sent.set(
      agent,
      times.filter((t) => now() - t < 61_000),
    );
  };

  const keyFor = (r: Request) =>
    r.key === 'gateway' ? gateway.key : keys[r.borrowedKeyOf ?? r.agent]!;

  const decide = async (r: Request, paced = true): Promise<DecisionView> => {
    if (paced) await pace(r.agent);
    const view = await api.call<DecisionView>(keyFor(r), 'POST', '/v1/decisions', {
      agent: r.agent,
      tool: r.tool,
      params: r.params,
      dry_run_supported: r.dryRunSupported ?? false,
      via: r.key === 'gateway' ? 'gateway' : 'sdk',
      idempotency_key: `showcase-${tenant.id}-${++asked}`,
    });
    decisionCount += 1;
    outcomes[view.outcome] = (outcomes[view.outcome] ?? 0) + 1;
    if (view.outcome === 'block') {
      for (const reason of view.reasons) {
        blockReasons[reason] = (blockReasons[reason] ?? 0) + 1;
      }
    }
    return view;
  };

  const report = async (r: Request, view: DecisionView) => {
    if (!r.result) return;
    await api.call(keyFor(r), 'POST', `/v1/decisions/${view.id}/result`, r.result);
    results[r.result.status] += 1;
  };

  // Approvals are answered a little after they are asked, as people do.
  const waiting: { r: Request; view: DecisionView }[] = [];
  const answer = async (keep = 0) => {
    while (waiting.length > keep) {
      const { r, view } = waiting.shift()!;
      const approve = r.approve ?? true;
      let answered;
      try {
        answered = await api.call(
          admin,
          'POST',
          `/v1/approvals/${view.approval!.id}/resolve`,
          {
            approve,
            resolved_by: r.approver ?? PEOPLE.platform,
            ...(r.note ? { note: r.note } : {}),
          },
        );
      } catch (err) {
        // It ran out of time first. The API recorded the expiry.
        if (err instanceof ApiError && err.status === 409) {
          approvals.expired += 1;
          continue;
        }
        throw err;
      }
      approvals[approve ? 'approved' : 'rejected'] += 1;
      if (approve && answered?.status !== 'rejected') await report(r, view);
    }
  };

  beforeWait = () => answer();

  const run = async (r: Request) => {
    const view = await decide(r);
    if (view.outcome === 'allow') await report(r, view);
    if (view.outcome === 'ask_human') {
      waiting.push({ r, view });
      await answer(3);
    }
    return view;
  };

  // What the actions report when they run.
  const ran = (failRate: number, failures: string[], silentRate = 0.03) => {
    if (chance(silentRate)) return null;
    if (chance(failRate)) return { status: 'failed' as const, detail: pick(failures) };
    return { status: 'executed' as const };
  };
  const orderId = () => `ORD-${between(100000, 189999)}`;
  const customerId = () => `CUS-${between(20000, 79999)}`;

  const refund = (): Request => {
    const roll = rand();
    const amount =
      roll < 0.7
        ? between(8, 100) * 100 - pick([0, 1, 5, 51])
        : roll < 0.92
          ? between(101, 500) * 100
          : between(520, 1400) * 100;
    return {
      agent: 'support-bot',
      tool: 'refund',
      key: 'agent',
      params: {
        order_id: orderId(),
        customer_id: customerId(),
        amount_minor: amount,
        currency: 'USD',
        reason: pick([
          'damaged on arrival',
          'late delivery',
          'wrong size',
          'not as described',
          'missing item',
        ]),
      },
      approver: PEOPLE.support,
      approve: chance(0.82),
      note: pick([undefined, 'Checked the order history', 'Customer sent photos']),
      result: ran(0.06, [
        'PaymentProviderError: refund declined by card issuer for order ORD-118204',
        'ETIMEDOUT calling the payments API after 10000 ms',
        'PaymentProviderError: original charge not found',
      ]),
    };
  };

  const credit = (): Request => {
    const big = chance(0.22);
    return {
      agent: 'billing-agent',
      tool: 'issue_credit',
      key: 'agent',
      params: {
        customer_id: customerId(),
        amount_minor: big ? between(60, 250) * 100 : between(5, 50) * 100,
        currency: 'USD',
        reason: pick(['service outage', 'billing error', 'goodwill', 'double charge']),
      },
      approver: PEOPLE.billing,
      approve: chance(0.7),
      note: pick([
        undefined,
        'Duplicate of an earlier credit',
        'Matches the outage window',
      ]),
      result: ran(0.05, ['ECONNRESET while posting the credit to the billing system']),
    };
  };

  const planChange = (): Request => {
    const plans = ['starter', 'growth', 'pro'];
    const from = pick(plans);
    const roll = rand();
    const to = roll < 0.06 ? 'enterprise' : pick(plans.filter((p) => p !== from));
    const direction =
      to === 'enterprise' || plans.indexOf(to) > plans.indexOf(from)
        ? 'upgrade'
        : 'downgrade';
    return {
      agent: 'billing-agent',
      tool: 'change_plan',
      key: 'agent',
      params: { customer_id: customerId(), from_plan: from, to_plan: to, direction },
      approver: PEOPLE.billing,
      approve: chance(0.8),
      result: ran(0.04, ['PlanChangeError: subscription is past due']),
    };
  };

  const suppliers = [
    'Northwind Packaging',
    'Bluebell Logistics',
    'Harbor Office Supply',
    'Cobalt Print Works',
    'Juniper Cleaning Services',
  ];
  const payment = (): Request => {
    const isNew = chance(0.2);
    const roll = rand();
    const amount =
      roll < 0.55
        ? between(40, 500) * 100
        : roll < 0.9
          ? between(600, 2400) * 100
          : between(5200, 9000) * 100;
    return {
      agent: 'procure-bot',
      tool: 'send_payment',
      key: 'agent',
      params: {
        po_number: `PO-${between(4000, 4999)}`,
        supplier: isNew
          ? pick(['Fernleaf Fixtures', 'Granite Shelving Co-op'])
          : pick(suppliers),
        amount_minor: amount,
        currency: chance(0.05) ? 'EUR' : 'USD',
        payee_is_new: isNew,
      },
      approver: PEOPLE.procurement,
      approve: chance(0.75),
      note: pick([
        undefined,
        'Matches the signed PO',
        'Supplier not on the approved list',
      ]),
      result: ran(0.05, ['BankRejectedError: payee account closed']),
    };
  };

  const addPayee = (): Request => ({
    agent: 'procure-bot',
    tool: 'add_payee',
    key: 'agent',
    params: {
      supplier: pick(['Fernleaf Fixtures', 'Granite Shelving Co-op']),
      country: 'US',
    },
    approver: PEOPLE.procurement,
    approve: chance(0.6),
    note: 'Checked the supplier against the vendor list',
    result: ran(0, []),
  });

  const recordUpdate = (): Request => {
    const roll = rand();
    const count =
      roll < 0.7
        ? between(1, 100)
        : roll < 0.9
          ? between(150, 8000)
          : between(12000, 60000);
    return {
      agent: 'ops-runner',
      tool: 'bulk_update_records',
      key: chance(0.85) ? 'gateway' : 'agent',
      dryRunSupported: true,
      params: {
        table: pick(['orders', 'customers', 'inventory', 'shipments']),
        record_count: count,
      },
      approver: PEOPLE.ops,
      approve: chance(0.8),
      result: ran(0.07, ['lock wait timeout on table "orders" after 50 s']),
    };
  };

  const dataExport = (): Request => {
    const roll = rand();
    const pii = roll > 0.45;
    const rows =
      roll < 0.45
        ? between(50, 1000)
        : roll < 0.85
          ? between(1200, 90000)
          : between(150000, 400000);
    const destination = pii && chance(0.15) ? 'partner_sftp' : 'internal';
    return {
      agent: 'ops-runner',
      tool: 'export_customer_data',
      key: chance(0.85) ? 'gateway' : 'agent',
      dryRunSupported: true,
      params: {
        dataset: pick(['orders_last_30_days', 'loyalty_members', 'returns_report']),
        row_count: rows,
        includes_pii: pii,
        destination,
      },
      approver: PEOPLE.security,
      approve: chance(0.65),
      note: pick([
        undefined,
        'Needed for the quarterly returns review',
        'Too broad, narrow the columns',
      ]),
      result: ran(0.03, ['ExportError: warehouse query cancelled']),
    };
  };

  // Approvals opened first, and left alone until they run out of time.
  log('Opening approvals that nobody will answer in time.');
  const expiring: DecisionView[] = [];
  for (const r of [
    {
      ...refund(),
      params: {
        order_id: orderId(),
        customer_id: customerId(),
        amount_minor: 32000,
        currency: 'USD',
        reason: 'late delivery',
      },
    },
    {
      ...refund(),
      params: {
        order_id: orderId(),
        customer_id: customerId(),
        amount_minor: 41000,
        currency: 'USD',
        reason: 'damaged on arrival',
      },
    },
    {
      ...credit(),
      params: {
        customer_id: customerId(),
        amount_minor: 18000,
        currency: 'USD',
        reason: 'billing error',
      },
    },
  ]) {
    const view = await decide(r);
    if (view.approval) expiring.push(view);
  }

  await activate(1, PEOPLE.platform);
  for (const r of [
    {
      ...payment(),
      params: {
        po_number: 'PO-4410',
        supplier: 'Bluebell Logistics',
        amount_minor: 240000,
        currency: 'USD',
        payee_is_new: false,
      },
    },
    { ...recordUpdate(), params: { table: 'inventory', record_count: 4500 } },
  ]) {
    const view = await decide(r);
    if (view.approval) expiring.push(view);
  }

  // Everyday traffic, mixed across agents.
  log('Everyday traffic.');
  const everyday: (() => Request)[] = [
    ...Array<() => Request>(n(120, 30)).fill(refund),
    ...Array<() => Request>(n(55, 18)).fill(credit),
    ...Array<() => Request>(n(22, 6)).fill(planChange),
    ...Array<() => Request>(n(32, 16)).fill(payment),
    ...Array<() => Request>(n(6, 2)).fill(addPayee),
    ...Array<() => Request>(n(32, 14)).fill(recordUpdate),
    ...Array<() => Request>(n(18, 6)).fill(dataExport),
  ];
  for (let i = everyday.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [everyday[i], everyday[j]] = [everyday[j]!, everyday[i]!];
  }
  for (const make of everyday) await run(make());

  // Bugs and stray requests that Watch should group.
  log('Agent bugs: a missing param, a tool no rule covers, an unregistered agent.');
  for (let i = 0; i < n(3, 2); i++) {
    const r = planChange();
    delete r.params.direction;
    await run(r);
  }
  for (let i = 0; i < n(3, 2); i++) {
    await run({
      agent: 'support-bot',
      tool: 'close_account',
      key: 'agent',
      params: { customer_id: customerId(), reason: 'customer asked' },
    });
  }
  for (let i = 0; i < n(4, 2); i++) {
    // A pricing script reused the support key under a new agent name.
    await decide(
      {
        agent: 'pricing-bot',
        borrowedKeyOf: 'support-bot',
        tool: 'update_price',
        key: 'agent',
        params: {
          sku: `SKU-${between(1000, 9999)}`,
          new_price_minor: between(500, 9000),
        },
      },
      false,
    ).then(() => undefined);
  }
  await answer();

  // The incident: ops-runner goes for protected tables and a huge update.
  log('Incident: ops-runner tries to delete ledger rows. Kill switch on.');
  for (const params of [
    { table: 'ledger', record_count: 40 },
    { table: 'ledger', record_count: 40 },
    { table: 'invoices', record_count: 12 },
  ]) {
    await run({
      agent: 'ops-runner',
      tool: 'delete_records',
      key: 'gateway',
      dryRunSupported: true,
      params,
    });
  }
  await run({
    agent: 'ops-runner',
    tool: 'bulk_update_records',
    key: 'gateway',
    dryRunSupported: true,
    params: { table: 'orders', record_count: 250000 },
  });
  await api.call(admin, 'POST', '/v1/kill-switch', {
    on: true,
    actor: PEOPLE.ops,
    reason:
      'ops-runner tried to delete ledger rows. Stopping every agent while we check.',
  });
  for (const make of [refund, refund, refund, credit, payment, recordUpdate]) {
    await run(make());
  }
  await api.call(admin, 'POST', '/v1/agents/ops-runner/status', {
    status: 'paused',
    actor: PEOPLE.ops,
  });
  await api.call(admin, 'POST', '/v1/kill-switch', {
    on: false,
    actor: PEOPLE.ops,
    reason: 'ops-runner is paused. The other agents can go back to work.',
  });
  log('Kill switch off. ops-runner stays paused.');
  for (const make of [recordUpdate, recordUpdate, refund, credit]) await run(make());

  await activate(2, PEOPLE.security);
  await api.call(admin, 'POST', '/v1/agents/ops-runner/status', {
    status: 'active',
    actor: PEOPLE.ops,
  });
  log('ops-runner back to work under the new rule.');
  await run({
    agent: 'ops-runner',
    tool: 'delete_records',
    key: 'gateway',
    dryRunSupported: true,
    params: { table: 'shipments', record_count: 8 },
  });
  for (let i = 0; i < n(10, 4); i++) await run(recordUpdate());
  for (let i = 0; i < n(12, 4); i++) await run(refund());

  // A burst of goodwill credits after a delivery outage runs into the cap.
  log('billing-agent asks for a burst of goodwill credits and meets its daily cap.');
  const burst: { r: Request; view: DecisionView }[] = [];
  let capped = 0;
  for (let i = 0; i < 60 && capped < 3; i++) {
    const r: Request = {
      agent: 'billing-agent',
      tool: 'issue_credit',
      key: 'agent',
      params: {
        customer_id: customerId(),
        amount_minor: 24000,
        currency: 'USD',
        reason: 'delivery outage goodwill',
      },
      approver: PEOPLE.billing,
      result: { status: 'executed' },
    };
    const view = await decide(r);
    if (view.outcome === 'ask_human') burst.push({ r, view });
    if (view.reasons.includes('spend_cap')) capped += 1;
  }
  // Tom approves a few and turns the rest down.
  burst.forEach((b, i) => {
    b.r.approve = i < 3;
    b.r.note = i < 3 ? 'Long-standing customers' : 'Bulk goodwill needs a finance review';
  });
  waiting.push(...burst);
  await answer();

  // procure-bot retries a failing supplier call in a tight loop.
  log('procure-bot retries in a tight loop and meets its rate limit.');
  const procure = AGENTS.find((a) => a.key === 'procure-bot')!;
  // Sent in parallel batches, so the loop is tight even over a slow link.
  let limited = 0;
  const retry: Request = {
    agent: 'procure-bot',
    tool: 'send_payment',
    key: 'agent',
    params: {
      po_number: 'PO-4777',
      supplier: 'Harbor Office Supply',
      amount_minor: 18500,
      currency: 'USD',
      payee_is_new: false,
    },
  };
  for (let round = 0; round < 6 && limited < 6; round++) {
    const batch = await Promise.all(
      Array.from({ length: Math.ceil(procure.ratePerMinute / 2) + 4 }, () =>
        decide(retry, false),
      ),
    );
    for (const view of batch) {
      if (view.reasons.includes('rate_limited')) limited += 1;
      else if (view.outcome === 'allow') {
        await api.call(keys['procure-bot']!, 'POST', `/v1/decisions/${view.id}/result`, {
          status: 'failed',
          detail: 'ECONNREFUSED connecting to the supplier portal',
        });
        results.failed += 1;
      }
    }
  }

  // Let the first approvals run out of time, then read them, which is when
  // the API records the expiry.
  const due = Math.max(...expiring.map((v) => Date.parse(v.approval!.expiresAt)));
  const wait = due - now() + 2_000;
  if (wait > 0) {
    log(
      `Waiting ${Math.ceil(wait / 1000)} s for ${expiring.length} approvals to run out of time.`,
    );
    await sleep(wait);
  }
  for (const v of expiring) {
    const read = await api.call<DecisionView>(admin, 'GET', `/v1/decisions/${v.id}`);
    if (read.status === 'expired') approvals.expired += 1;
  }

  // Watch: save every agent's score with its inputs.
  const saved = await api.call(admin, 'POST', '/v1/watch/scores?window_days=30');
  const scores: Record<string, number | null> = {};
  for (const a of AGENTS) {
    const s = await api.call(
      admin,
      'GET',
      `/v1/watch/agents/${a.key}/score?window_days=30`,
    );
    scores[a.key] = typeof s?.overall === 'number' ? s.overall : null;
  }
  void saved;
  const failures = await api.call(admin, 'GET', '/v1/watch/failures?window_days=30');
  const groups: { label: string; tool: string; count: number }[] = failures.groups ?? [];

  // The evidence must verify. If it does not, the run fails.
  const verify = await api.call(admin, 'GET', '/v1/events/verify');
  const evidence = {
    ok: verify.ok === true,
    events: verify.checked ?? 0,
    signed: verify.signatures?.signed ?? 0,
  };

  // Standards packs: how many items each framework now has evidence for.
  const standards: ShowcaseReport['standards'] = {};
  const list = await api.call(admin, 'GET', '/v1/standards');
  for (const f of list.frameworks as { id: string }[]) {
    const r = await api.call(admin, 'GET', `/v1/standards/${f.id}?window_days=30`);
    standards[f.id] = r.summary.evidence;
  }

  let insure: ShowcaseReport['insure'] = null;
  if ((edition.features ?? []).includes('insure')) {
    const exposure = await api.call(admin, 'GET', '/v1/insure/exposure?window_days=90');
    const price = await api.call(admin, 'GET', '/v1/insure/price?window_days=90');
    await api.call(admin, 'GET', '/v1/insure/pack?window_days=90');
    insure = {
      exposureAgents: exposure.agents.length,
      indicativeAnnualMinor: price.price.indicativeAnnualMinor,
    };
  }

  const out: ShowcaseReport = {
    tenantId: tenant.id,
    tenantName: tenant.name,
    edition: edition.edition,
    decisions: decisionCount,
    outcomes,
    approvals,
    results,
    blockReasons,
    policyVersions: policies.length,
    evidence,
    failureGroups: groups.length,
    scores,
    standards,
    insure,
  };

  log('');
  log(
    `Decisions: ${decisionCount}. ${Object.entries(outcomes)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}.`,
  );
  log(
    `Approvals: ${approvals.approved} approved, ${approvals.rejected} rejected, ${approvals.expired} expired.`,
  );
  log(`Results: ${results.executed} executed, ${results.failed} failed.`);
  log(
    `Failure groups: ${groups.length}. Largest: ${groups
      .slice(0, 3)
      .map((g) => `${g.label} (${g.tool}, ${g.count})`)
      .join('; ')}.`,
  );
  log(
    `Scores: ${Object.entries(scores)
      .map(([k, v]) => `${k} ${v ?? 'not enough data'}`)
      .join(', ')}.`,
  );
  log(
    `Evidence: ${evidence.events} events, ${evidence.signed} signed, ${evidence.ok ? 'verifies' : 'DOES NOT VERIFY'}.`,
  );
  log(
    `Standards: ${Object.entries(standards)
      .map(
        ([id, c]) =>
          `${id} ${(c.backed ?? 0) + (c.partly_backed ?? 0)} items with evidence`,
      )
      .join(', ')}.`,
  );
  log(
    insure
      ? `Insure: ${insure.exposureAgents} agents priced, indicative ${money(insure.indicativeAnnualMinor)} a year.`
      : 'Insure: not on this server (Community edition).',
  );
  if (!evidence.ok)
    throw new Error('The evidence does not verify. See GET /v1/events/verify.');
  return out;
}

// One fresh refund that waits for a person, for the live part of the demo.
export async function askOnce(apiUrl: string, adminKey: string) {
  return new Api(apiUrl).call<DecisionView>(adminKey, 'POST', '/v1/decisions', {
    agent: 'support-bot',
    tool: 'refund',
    params: {
      order_id: 'ORD-190417',
      customer_id: 'CUS-48213',
      amount_minor: 24000,
      currency: 'USD',
      reason: 'damaged on arrival',
    },
  });
}

export class TenantNotEmptyError extends Error {
  constructor(name: string) {
    super(
      `The tenant "${name}" already has agents, policies or decisions. Nothing was seeded. ` +
        'Seed a new tenant, or run with DATABASE_URL and --reset.',
    );
  }
}

// ---------------------------------------------------------------------------
// Reset: retire the old tenant without deleting anything.

export async function retireTenant(
  apiUrl: string,
  previousKey: string,
  name: string,
  rename: (tenantId: string, newName: string) => Promise<void>,
  at: Date,
): Promise<string> {
  const api = new Api(apiUrl);
  const old = await api.call(previousKey, 'GET', '/v1/tenant');
  if (
    normaliseTenantName(old.name).toLowerCase() !==
    normaliseTenantName(name).toLowerCase()
  ) {
    throw new Error(
      `The previous admin key belongs to "${old.name}", not "${name}". Nothing was reset.`,
    );
  }
  await api.call(previousKey, 'POST', '/v1/kill-switch', {
    on: true,
    actor: 'seed-showcase --reset',
    reason: 'Demo reset. This tenant is retired.',
  });
  // Every other key goes. The API will not let a key revoke itself, and
  // that is fine: the old admin key keeps working, so the retired tenant's
  // evidence can still be read, exported and verified.
  const list = await api.call<
    { id: string; role: string; revokedAt: string | null; prefix: string }[]
  >(previousKey, 'GET', '/v1/keys');
  const mine = list.filter((k) => !k.revokedAt && previousKey.startsWith(k.prefix));
  for (const k of list) {
    if (k.revokedAt || mine.includes(k)) continue;
    await api.call(previousKey, 'POST', `/v1/keys/${k.id}/revoke`, {
      actor: 'seed-showcase --reset',
    });
  }
  const retiredName = `${normaliseTenantName(name)} (retired ${at.toISOString().slice(0, 16)}Z)`;
  await rename(old.id, retiredName);
  return retiredName;
}

// ---------------------------------------------------------------------------
// The command.

const USAGE = `Usage:
  seed-showcase --api-url <url> [--name <tenant>] [--key-out <file>] [--reset] [--quick]
      Creates the tenant (needs DATABASE_URL) and seeds it.
  seed-showcase --api-url <url> --admin-key-file <file> [--quick]
      Seeds an empty tenant over the API. RISKBOUND_ADMIN_KEY works too.
  seed-showcase --api-url <url> --admin-key-file <file> --ask
      Makes one refund request that waits for a person.`;

function readKey(file: string | undefined, envName: string): string | undefined {
  const raw = file ? readFileSync(file, 'utf8') : process.env[envName];
  const key = raw?.trim();
  return key ? key : undefined;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      'api-url': { type: 'string' },
      name: { type: 'string' },
      'admin-key-file': { type: 'string' },
      'previous-admin-key-file': { type: 'string' },
      'key-out': { type: 'string' },
      'policies-dir': { type: 'string' },
      reset: { type: 'boolean', default: false },
      quick: { type: 'boolean', default: false },
      ask: { type: 'boolean', default: false },
    },
    strict: true,
  });
  const apiUrl = values['api-url']?.replace(/\/+$/, '');
  if (!apiUrl) {
    console.error(USAGE);
    return 2;
  }
  const policiesDir = values['policies-dir'] ?? path.resolve('policies');
  const givenKey = readKey(values['admin-key-file'], 'RISKBOUND_ADMIN_KEY');

  if (values.ask) {
    if (!givenKey) {
      console.error('--ask needs the demo admin key.\n' + USAGE);
      return 2;
    }
    const view = await askOnce(apiUrl, givenKey);
    console.log(
      `Decision ${view.id}: ${view.outcome}. It is waiting on the Approvals page.`,
    );
    return 0;
  }

  if (givenKey) {
    if (values.reset || values.name || values['key-out']) {
      console.error(
        'With an admin key the tenant already exists, so --name, --key-out and --reset do not apply.\n' +
          USAGE,
      );
      return 2;
    }
    await seedShowcase({ apiUrl, adminKey: givenKey, policiesDir, quick: values.quick });
    return 0;
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error(
      'Give --admin-key-file, or set DATABASE_URL to create the tenant.\n' + USAGE,
    );
    return 2;
  }
  const name = values.name ?? DEFAULT_TENANT_NAME;
  const pool = createPool(url);
  const db = createDb(pool);
  try {
    let created;
    try {
      created = await createTenant(db, name);
    } catch (err) {
      if (!(err instanceof TenantExistsError)) throw err;
      if (!values.reset) {
        console.error(`${err.message} Run with --reset to retire it and seed a new one.`);
        return 3;
      }
      const previous = readKey(
        values['previous-admin-key-file'],
        'RISKBOUND_PREVIOUS_ADMIN_KEY',
      );
      if (!previous) {
        console.error(
          "--reset needs the old tenant's admin key, in RISKBOUND_PREVIOUS_ADMIN_KEY or --previous-admin-key-file.",
        );
        return 2;
      }
      const retired = await retireTenant(
        apiUrl,
        previous,
        name,
        (tenantId, newName) =>
          runWithTenant(tenantId, async () => {
            await db
              .update(tenants)
              .set({ name: newName })
              .where(eq(tenants.id, tenantId));
          }),
        new Date(),
      );
      console.log(
        `The old tenant is now "${retired}": kill switch on, other keys revoked. Its admin key still reads it.`,
      );
      created = await createTenant(db, name);
    }
    console.log(`Tenant created: ${created.tenantId}`);
    if (values['key-out']) {
      writeFileSync(values['key-out'], `${created.adminKey}\n`, { mode: 0o600 });
      chmodSync(values['key-out'], 0o600);
      console.log(`Admin key written to ${values['key-out']} (mode 600).`);
    } else {
      console.log(`Admin key: ${created.adminKey}`);
      console.log('Store it now. It cannot be shown again: only its hash is kept.');
    }
    await seedShowcase({
      apiUrl,
      adminKey: created.adminKey,
      policiesDir,
      quick: values.quick,
    });
    return 0;
  } finally {
    await pool.end();
  }
}

if (/seed-showcase\.(ts|js)$/.test(process.argv[1] ?? '')) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      if (err instanceof TenantNotEmptyError) {
        console.error(err.message);
        process.exit(3);
      }
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
