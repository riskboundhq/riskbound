import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainError } from '../../common/errors';
import { events } from '../../db/schema';
import type { Db } from '../../db/types';
import type { RateLimiter } from '../limits/rate-limiter';

export const FEED = Symbol('FEED');

// The most items one read returns, and the default.
export const FEED_MAX = 1000;
export const FEED_DEFAULT = 200;
// Reads one key may make in a minute. A collector that polls every few
// seconds is far inside it.
const READS_A_MINUTE = 120;

export const feedSchema = z.object({
  // The last `seq` the caller has. 0, or left out, starts from the first.
  after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  limit: z.coerce.number().int().min(1).max(FEED_MAX).default(FEED_DEFAULT),
  // Only these categories, comma-separated. Left out means all of them.
  category: z
    .string()
    .max(200)
    .optional()
    .transform((v) =>
      v
        ? v
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean)
        : null,
    ),
});
export type FeedQuery = z.infer<typeof feedSchema>;

export const FEED_CATEGORIES = [
  'decision',
  'approval',
  'alert',
  'access',
  'config',
  'agent',
  'run',
  'tool',
  'passport',
  'evidence',
  'loss',
  'cover',
] as const;
export type FeedCategory = (typeof FEED_CATEGORIES)[number];
export type FeedSeverity = 'info' | 'low' | 'medium' | 'high';

export interface FeedItem {
  // The place of the event in the organisation's record. It only goes up,
  // with no gaps, so the last one read is where the next read starts.
  seq: number;
  id: string;
  time: string;
  type: string;
  category: FeedCategory;
  severity: FeedSeverity;
  // One line a person can read in an alert queue.
  summary: string;
  actor: string | null;
  agent: string | null;
  tool: string | null;
  outcome: string | null;
  decisionId: string | null;
  // The event's other fields, from a fixed list of names. Never an action's
  // params, a text, a note or a key.
  detail: Record<string, Detail>;
}

type Scalar = string | number | boolean | null;
type Detail = Scalar | string[] | Record<string, Scalar | string[]>;

// What a field may be called to go into `detail`. Anything else an event
// holds is left out, so an event type added later says less here until its
// fields are listed, and never more.
const SAFE = new Set([
  'admitted',
  'agent',
  'agents',
  'alert_id',
  'answer',
  'approval_expires_at',
  'approval_id',
  'approve',
  'approved_only',
  'audience',
  'change',
  'claim_id',
  'claimed_via',
  'cover_id',
  'decision_outcome',
  'email',
  'enforce',
  'expires_at',
  'failed',
  'from',
  'gateway_key_id',
  'holds',
  'key_bound',
  'key_id',
  'kind',
  'label',
  'loss_id',
  'mode',
  'not_run',
  'occurrences',
  'on',
  'org_id',
  'org_name',
  'outcome',
  'pack',
  'passed',
  'passkey_id',
  'passport_id',
  'person_id',
  'policy_version',
  'prefix',
  'protocol',
  'public_id',
  'reasons',
  'resolved_by',
  'role',
  'run_id',
  'server',
  'session_id',
  'status',
  'step_id',
  'supported',
  'terms_digest',
  'to',
  'tool',
  'unbound_keys',
  'unmet',
  'version',
  'via',
]);

// Objects inside an event that are worth keeping, each cut down to its own
// short list of fields.
const NESTED: Record<string, readonly string[]> = {
  passport: ['id', 'org_id', 'org_name', 'agent'],
  behaviour: ['learned', 'score', 'level'],
  run: ['actions', 'spent_minor', 'minutes'],
  // The rules an organisation set for outside agents (docs/adr/0045).
  rules: [
    'key_bound',
    'bound_keys_only',
    'approved_tools_only',
    'people_only',
    'live_policy',
    'attack_test',
    'attack_test_max_age_days',
    'min_decisions_30d',
  ],
};

// The names of keys and people are theirs to choose and are kept. A run's
// name is free text written by an agent's code, so it is not.
const NAMED = /^(api_key|gateway_key|person)\./;

// Fields that are safe in one kind of event and free text in another. A
// passport's refusal is a code. The kill switch's reason is what a person
// typed.
const ALSO: Record<string, readonly string[]> = {
  'passport.presented': ['reason'],
};

function scalar(value: unknown): Scalar | undefined {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return value.slice(0, 300);
  return undefined;
}

function field(value: unknown): Scalar | string[] | undefined {
  if (Array.isArray(value)) {
    return value
      .filter((v): v is string => typeof v === 'string')
      .slice(0, 50)
      .map((v) => v.slice(0, 120));
  }
  return scalar(value);
}

function detailOf(type: string, payload: Record<string, unknown>) {
  const out: Record<string, Detail> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (
      SAFE.has(key) ||
      (key === 'name' && NAMED.test(type)) ||
      ALSO[type]?.includes(key)
    ) {
      const kept = field(value);
      if (kept !== undefined) out[key] = kept;
      continue;
    }
    const inner = NESTED[key];
    if (inner && value && typeof value === 'object' && !Array.isArray(value)) {
      const cut: Record<string, Scalar | string[]> = {};
      for (const name of inner) {
        const kept = field((value as Record<string, unknown>)[name]);
        if (kept !== undefined) cut[name] = kept;
      }
      out[key] = cut;
    }
  }
  // What screening found, as codes with where and how many. Never the text.
  const findings = (payload.screening as { findings?: unknown } | null | undefined)
    ?.findings;
  if (Array.isArray(findings)) {
    out.findings = findings
      .filter(
        (f): f is { code: string; where: string; count: number } =>
          !!f &&
          typeof f === 'object' &&
          typeof (f as { code?: unknown }).code === 'string',
      )
      .slice(0, 50)
      .map((f) => `${f.code}@${String(f.where).slice(0, 60)}x${Number(f.count) || 1}`);
  }
  return out;
}

const text = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 ? v.slice(0, 300) : null;

function categoryOf(type: string): FeedCategory {
  if (type.startsWith('decision.') || type === 'result.screened') return 'decision';
  if (type.startsWith('approval.')) return 'approval';
  if (type.startsWith('alert.')) return 'alert';
  if (type.startsWith('passport.')) return 'passport';
  if (type.startsWith('loss.')) return 'loss';
  // Enterprise: the terms of a guarantee and claims on it (docs/adr/0044).
  if (type.startsWith('cover.') || type.startsWith('claim.')) return 'cover';
  if (type.startsWith('agent.')) return 'agent';
  if (type.startsWith('run.')) return 'run';
  if (type.startsWith('tool.')) return 'tool';
  if (
    type.startsWith('api_key.') ||
    type.startsWith('gateway_key.') ||
    type.startsWith('person.') ||
    type === 'sso.signed_in'
  ) {
    return 'access';
  }
  if (type.startsWith('attack_test.') || type.startsWith('certificate.')) {
    return 'evidence';
  }
  return 'config';
}

// Alerts about a secret, injected wording or the record itself are the
// ones a security team is paged for.
const LOUD_ALERTS = /secret|injection|evidence|kill_switch|tool_changed/;

function severityOf(type: string, p: Record<string, unknown>): FeedSeverity {
  if (type === 'alert.raised') {
    return LOUD_ALERTS.test(String(p.kind ?? '')) ? 'high' : 'medium';
  }
  if (type === 'tenant.kill_switch_changed') return p.on === true ? 'high' : 'low';
  if (type === 'decision.made') {
    if (p.outcome === 'block') return 'medium';
    return p.outcome === 'ask_human' ? 'low' : 'info';
  }
  if (type === 'result.screened') return p.outcome === 'withhold' ? 'medium' : 'low';
  if (type === 'tool.changed') return 'medium';
  if (type === 'loss.recorded') return 'medium';
  if (type === 'passport.presented') return p.admitted === false ? 'low' : 'info';
  if (type === 'agent.status_changed') return 'low';
  if (type === 'run.stopped') return 'low';
  // Many wrong passwords in a row for one person: someone may be guessing.
  if (type === 'person.sign_in_held') return 'medium';
  // A certificate that lapsed is something an admin should see.
  if (type === 'certificate.lapsed') return 'medium';
  if (type === 'incident.opened') return 'medium';
  if (type === 'incident.item_added' || type === 'incident.closed') return 'info';
  if (
    type === 'person.signed_in' ||
    type === 'sso.signed_in' ||
    type === 'decision.result' ||
    type === 'run.closed' ||
    type === 'passport.issued' ||
    type === 'approval.resolved' ||
    type === 'approval.expired'
  ) {
    return 'info';
  }
  // Everything else changes who can act or what the rules are.
  return 'low';
}

function summaryOf(type: string, p: Record<string, unknown>): string {
  const agent = text(p.agent);
  const tool = text(p.tool);
  const who = text(p.actor);
  const by = who ? ` by ${who}` : '';
  switch (type) {
    case 'decision.made': {
      const reasons = Array.isArray(p.reasons) ? p.reasons.slice(0, 5).join(', ') : '';
      return `${String(p.outcome)}: ${agent ?? 'an agent'} asked for ${tool ?? 'a tool'}${reasons ? ` (${reasons})` : ''}`;
    }
    case 'decision.result':
      return `An action was reported ${String(p.status ?? 'done')}`;
    case 'approval.resolved':
      return `An approval was ${p.approve === false ? 'refused' : 'given'}${text(p.resolved_by) ? ` by ${text(p.resolved_by)}` : ''}`;
    case 'approval.expired':
      return 'An approval request ran out with no answer';
    case 'alert.raised':
      return text(p.summary) ?? `Alert: ${String(p.kind)}`;
    case 'alert.resolved':
      return `An alert was resolved${by}: ${String(p.kind)}`;
    case 'tenant.kill_switch_changed':
      return `The kill switch was turned ${p.on ? 'on' : 'off'}${by}`;
    case 'agent.status_changed':
      return `Agent ${agent ?? ''} is now ${String(p.status ?? p.to ?? 'changed')}${by}`;
    case 'policy.activated':
      return `Policy version ${String(p.version)} was made live${by}`;
    case 'api_key.created':
    case 'gateway_key.created':
      return `A ${String(p.role ?? 'gateway')} key was made${by}`;
    case 'api_key.revoked':
    case 'gateway_key.revoked':
      return `A key was revoked${by}`;
    case 'person.added':
      return `${text(p.email) ?? 'A person'} was added as ${String(p.role)}${by}`;
    case 'person.removed':
      return `${text(p.email) ?? 'A person'} was removed${by}`;
    case 'person.role_changed':
      return `${text(p.email) ?? 'A person'} went from ${String(p.from)} to ${String(p.to)}${by}`;
    case 'billing.changed':
      return `Billing went from ${String(p.from)} to ${String(p.to)}`;
    case 'programme.enrolled':
      return `The organisation joined the cover programme of ${String(p.provider)}${by}`;
    case 'programme.left':
      return `The organisation left the cover programme${by}`;
    case 'programme.claim_submitted':
      return `A claim was put in under the cover programme${by}`;
    case 'programme.claim_withdrawn':
      return `A claim under the cover programme was withdrawn${by}`;
    case 'programme.claim_decided':
      return `A claim under the cover programme was ${p.decision === 'approve' ? 'approved' : 'declined'}`;
    case 'programme.claim_paid':
      return `A claim under the cover programme was marked as paid`;
    case 'incident.opened':
      return `An incident was opened${by}`;
    case 'incident.closed':
      return `An incident was closed${by}`;
    case 'incident.reopened':
      return `An incident was reopened${by}`;
    case 'incident.item_added':
      return `A ${String(p.kind)} was added to an incident${by}`;
    case 'certificate.issued':
      return `A Riskbound certificate was issued to ${text(p.name) ?? 'this organisation'}${by}`;
    case 'certificate.lapsed':
      return 'The Riskbound certificate lapsed: a criterion of the standard stopped holding';
    case 'certificate.restored':
      return 'The Riskbound certificate was restored: the standard is met again';
    case 'certificate.withdrawn':
      return `The Riskbound certificate was withdrawn${by}`;
    case 'certificate.listed':
      return `The Riskbound certificate was ${p.on ? 'put in' : 'taken out of'} the public directory${by}`;
    case 'tool.exposure_set':
      return `What the tool ${text(p.tool) ?? ''} exposes was ${p.to === null ? 'left to the caller again' : 'set'}${by}`;
    case 'person.password_set':
      return `${text(p.email) ?? 'A person'} set a password`;
    case 'person.sign_in_held':
      return `Sign-in by password was held for ${text(p.email) ?? 'a person'} after ${String(p.tries)} wrong tries`;
    case 'person.signed_in':
    case 'sso.signed_in':
      return `${text(p.email) ?? 'A person'} signed in`;
    case 'tool.changed':
      return `A tool offered to ${agent ?? 'an agent'} changed after it was approved`;
    case 'result.screened':
      return `What ${tool ?? 'a tool'} sent back was ${p.outcome === 'withhold' ? 'withheld' : 'delivered with findings'}`;
    case 'passport.presented':
      return `A passport of ${text(p.org_name) ?? 'another organisation'} was ${p.admitted ? 'admitted' : `refused (${String(p.reason)})`}`;
    case 'passport.issued':
      return `A passport was made for ${agent ?? 'an agent'}`;
    case 'loss.recorded':
      return `A loss was recorded for ${agent ?? 'an agent'}${by}`;
    case 'loss.updated':
      return `A recorded loss was changed${by}`;
    case 'requirements.changed':
      return `The requirements for outside agents were changed${by}, and are ${p.enforce ? 'enforced' : 'not enforced'}`;
    case 'requirements.published':
      return `The requirements for outside agents were ${p.on ? 'published' : 'taken down'}${by}`;
    case 'attack_test.listed':
      return `An attack test was ${p.on ? 'added to' : 'taken off'} the public list${by}`;
    case 'cover.activated':
      return `A cover came into force${by}`;
    case 'cover.ended':
      return `A cover was ended${by}`;
    case 'claim.opened':
      return `A claim was opened for ${agent ?? 'an agent'}${by}`;
    case 'claim.submitted':
      return `A claim was sent to the provider${by}`;
    case 'claim.decided':
      return `The provider's answer to a claim was recorded as ${String(p.answer)}${by}`;
    case 'claim.paid':
      return `A claim was recorded as paid${by}`;
    case 'claim.withdrawn':
      return `A claim was withdrawn${by}`;
    case 'run.stopped':
      return `A run was stopped${by}`;
    default:
      return `${type.replace(/[._]/g, ' ')}${by}`;
  }
}

// A feed for security tools (docs/adr/0042): the organisation's record, in
// order, as flat items a log collector can read. It reads the evidence log
// and changes nothing. It leaves out everything an action carried.
export class FeedService {
  constructor(private readonly deps: { db: Db; limiter: RateLimiter }) {}

  async read(tenantId: string, keyId: string, query: FeedQuery) {
    if (!(await this.deps.limiter.hit(`feed:${keyId}`, READS_A_MINUTE, 60))) {
      throw new DomainError(
        'rate_limited',
        'The feed was read too often. Read it at most twice a second',
        429,
      );
    }
    const wanted = query.category
      ? query.category.filter((c): c is FeedCategory =>
          (FEED_CATEGORIES as readonly string[]).includes(c),
        )
      : null;
    // One more than asked for, to say whether more is waiting.
    const rows = await this.deps.db
      .select({
        seq: events.seq,
        id: events.id,
        type: events.type,
        decisionId: events.decisionId,
        payload: events.payload,
        createdAt: events.createdAt,
      })
      .from(events)
      .where(and(eq(events.tenantId, tenantId), gt(events.seq, query.after)))
      .orderBy(asc(events.seq))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const items: FeedItem[] = [];
    for (const row of page) {
      const category = categoryOf(row.type);
      if (wanted && !wanted.includes(category)) continue;
      const p = row.payload ?? {};
      items.push({
        seq: row.seq,
        id: row.id,
        time: row.createdAt.toISOString(),
        type: row.type,
        category,
        severity: severityOf(row.type, p),
        summary: summaryOf(row.type, p),
        actor: text(p.actor) ?? text(p.resolved_by),
        agent: text(p.agent),
        tool: text(p.tool),
        outcome: text(p.outcome),
        decisionId: row.decisionId,
        detail: detailOf(row.type, p),
      });
    }
    const [last] = await this.deps.db
      .select({ seq: sql<number>`coalesce(max(${events.seq}), 0)::int` })
      .from(events)
      .where(eq(events.tenantId, tenantId));
    return {
      items,
      // Where the next read starts: pass it as `after`. It moves past
      // events a category filter left out, so they are not read again.
      next: page.length > 0 ? page[page.length - 1]!.seq : query.after,
      more: rows.length > query.limit,
      // The newest event there is, to see how far behind a reader is.
      latest: last?.seq ?? 0,
    };
  }
}
