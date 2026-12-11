import { createHash, createPublicKey, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  InvalidInputError,
  NotFoundError,
} from '../../common/errors';
import { canonicalJson } from '../../common/hash';
import {
  admittedOrgs,
  agents,
  attackTests,
  decisions,
  passportsSeen,
  policies,
  requirements,
  tenants,
} from '../../db/schema';
import { rowsOf } from '../../db/rows';
import type { Db } from '../../db/types';
import { agentsHeldTo, type Principal } from '../auth/api-keys.service';
import type { EventLog } from '../decisions/event-log';
import type { EventSigner } from '../evidence/signer';
import type { SigningKeyStore } from '../evidence/signing-keys';
import { verifySignature } from '../evidence/verify';
import type { RateLimiter } from '../limits/rate-limiter';
import type { PassportContext } from '../policy/policy-engine';
import { evaluate, rulesSchema } from '../requirements/rules';

export const PASSPORTS = Symbol('PASSPORTS');

// What a passport says it is. Part of what is signed, so a signature made
// for anything else the server signs is not a passport's.
export const PASSPORT_KIND = 'riskbound-passport-1';
// What every passport starts with.
export const PASSPORT_PREFIX = 'rbp1.';
// How long a passport lasts unless asked otherwise, and the most it can.
export const PASSPORT_DEFAULT_MINUTES = 15;
export const PASSPORT_MAX_MINUTES = 60;
// How far the clocks of two servers may differ.
const SKEW_MS = 60 * 1000;
// The days of an agent's record a passport counts.
export const RECORD_DAYS = 30;
// The most organisations one organisation can list.
export const MAX_ADMITTED = 200;
// Passports one agent may be given in a minute, and passports one
// organisation may be shown in a minute.
const ISSUES_A_MINUTE = 60;
const CHECKS_A_MINUTE = 1200;

const agentName = z.string().min(1).max(120);
// Where the passport will be shown: the address of the other side's
// gateway, say. A passport made for one place does not work at another.
const audience = z.string().trim().min(3).max(300);
const actor = z.string().trim().min(1).max(120).optional();

export const issueSchema = z.object({
  agent: agentName,
  audience,
  minutes: z.number().int().min(1).max(PASSPORT_MAX_MINUTES).optional(),
});
export type IssuePassport = z.infer<typeof issueSchema>;

export const checkSchema = z.object({
  passport: z.string().min(20).max(12_000),
  audience,
});
export type CheckPassport = z.infer<typeof checkSchema>;

export const admissionSchema = z.object({
  mode: z.enum(['none', 'listed']),
  actor,
});
export type SetAdmission = z.infer<typeof admissionSchema>;

const orgId = z.string().regex(/^org_[a-z2-7]{20}$/, 'is not an organisation id');
export const admitOrgSchema = z.object({
  org_id: orgId,
  label: z.string().trim().min(1).max(80),
  actor,
});
export type AdmitOrg = z.infer<typeof admitOrgSchema>;
export const removeOrgSchema = z.object({ org_id: orgId, actor });
export type RemoveOrg = z.infer<typeof removeOrgSchema>;

export class NoSigningKeyError extends DomainError {
  constructor() {
    super(
      'not_set_up',
      'This server signs nothing, so it cannot make or check a passport. Give it an evidence signing key',
      409,
    );
  }
}

// What a passport states. Every field is a fact this server holds at the
// moment it signs. None is a promise about what the agent will do.
export interface Passport {
  kind: typeof PASSPORT_KIND;
  id: string;
  issuedAt: string;
  expiresAt: string;
  // Where it may be shown.
  audience: string;
  org: {
    id: string;
    // What the organisation calls itself. Nobody checked that it is who it
    // says it is.
    name: string;
  };
  agent: {
    name: string;
    title: string;
    registeredAt: string;
  };
  // Whether the passport was asked for with a key that can act for this
  // agent only. Without it, any key of the organisation could have asked.
  keyBound: boolean;
  policy: { version: number; liveSince: string | null } | null;
  controls: {
    boundKeysOnly: boolean;
    approvedToolsOnly: boolean;
    peopleOnly: boolean;
  };
  // The organisation's last attack test (docs/adr/0039), or null if it
  // never ran one.
  attackTest: {
    pack: string;
    ranAt: string;
    policyVersion: number | null;
    passed: number;
    failed: number;
    notRun: number;
    holds: boolean;
    // Whether the live policy is still the one that was tested.
    current: boolean;
  } | null;
  // What this agent asked for in the last RECORD_DAYS days, by outcome.
  record: {
    days: number;
    decisions: number;
    allowed: number;
    held: number;
    blocked: number;
  };
}

interface Signature {
  algorithm: string;
  keyId: string;
  signature: string;
}

// Why a passport was not admitted. Each is a code a caller can act on.
export type Refusal =
  | 'malformed'
  | 'unknown_key'
  | 'bad_signature'
  | 'expired'
  | 'not_yet_valid'
  | 'wrong_audience'
  | 'holder_stopped'
  | 'not_admitting'
  | 'org_not_listed'
  // The organisation's own rules for agents it admits (docs/adr/0045).
  | 'requirements_not_met';

export type Checked =
  | { admitted: true; passport: Passport }
  | {
      admitted: false;
      reason: Refusal;
      passport: Passport | null;
      // The rules it did not meet, when the reason is requirements_not_met.
      unmet?: string[];
    };

// What the policy reads as context.passport for a checked passport.
export function toPassportContext(passport: Passport, now: Date): PassportContext {
  const test = passport.attackTest;
  return {
    present: true,
    org: passport.org.id,
    agent: passport.agent.name,
    key_bound: passport.keyBound,
    attack_test_run: test !== null,
    attack_test_holds: test?.holds ?? false,
    attack_test_current: test?.current ?? false,
    attack_test_age_days: test
      ? Math.max(
          0,
          Math.floor((now.getTime() - new Date(test.ranAt).getTime()) / 86_400_000),
        )
      : 0,
    decisions_30d: passport.record.decisions,
    blocked_30d: passport.record.blocked,
  };
}

const digestOf = (passport: Passport) =>
  createHash('sha256').update(canonicalJson(passport), 'utf8').digest();

function encode(passport: Passport, signature: Signature): string {
  const body = Buffer.from(JSON.stringify({ passport, signature }), 'utf8');
  return `${PASSPORT_PREFIX}${body.toString('base64url')}`;
}

const text = z.string().max(400);
const count = z.number().int().min(0);
const passportShape = z
  .object({
    kind: z.literal(PASSPORT_KIND),
    id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    audience: text,
    org: z.object({ id: orgId, name: text }).strict(),
    agent: z
      .object({ name: text, title: text, registeredAt: z.string().datetime() })
      .strict(),
    keyBound: z.boolean(),
    policy: z
      .object({ version: z.number().int(), liveSince: z.string().datetime().nullable() })
      .strict()
      .nullable(),
    controls: z
      .object({
        boundKeysOnly: z.boolean(),
        approvedToolsOnly: z.boolean(),
        peopleOnly: z.boolean(),
      })
      .strict(),
    attackTest: z
      .object({
        pack: text,
        ranAt: z.string().datetime(),
        policyVersion: z.number().int().nullable(),
        passed: count,
        failed: count,
        notRun: count,
        holds: z.boolean(),
        current: z.boolean(),
      })
      .strict()
      .nullable(),
    record: z
      .object({
        days: count,
        decisions: count,
        allowed: count,
        held: count,
        blocked: count,
      })
      .strict(),
  })
  .strict();
const tokenShape = z
  .object({
    passport: passportShape,
    signature: z
      .object({
        algorithm: z.string().max(40),
        keyId: z.string().max(200),
        signature: z.string().max(2000),
      })
      .strict(),
  })
  .strict();

function decode(value: string): { passport: Passport; signature: Signature } | null {
  if (!value.startsWith(PASSPORT_PREFIX)) return null;
  try {
    const raw = Buffer.from(value.slice(PASSPORT_PREFIX.length), 'base64url');
    const parsed = tokenShape.safeParse(JSON.parse(raw.toString('utf8')));
    return parsed.success ? (parsed.data as never) : null;
  } catch {
    return null;
  }
}

// A passport for an agent, and admitting an outside agent on one
// (docs/adr/0041).
//
// A passport is a statement this server signs: which organisation runs the
// agent, which policy is live, what its last attack test found, and what the
// agent asked for lately. It is made for one place and lasts minutes. The
// organisation it is shown to must be on the same server: this service
// checks the signature against the server's own keys, asks whether the
// holder can still act, and applies the admitting organisation's own list.
//
// It never decides an action. A checked passport is handed to the policy as
// context.passport, and the policy decides.
export class PassportService {
  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      limiter: RateLimiter;
      signer: EventSigner | null;
      keys: SigningKeyStore;
    },
  ) {}

  get available(): boolean {
    return this.deps.signer !== null;
  }

  // ---- The organisation's own side: its id, and its agents' passports.

  // The public id this organisation's passports carry, made the first time
  // it is asked for.
  async org(tenantId: string): Promise<{ id: string; name: string }> {
    const [row] = await this.deps.db
      .select({ id: tenants.passportOrgId, name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!row) throw new NotFoundError('tenant');
    if (row.id) return { id: row.id, name: row.name };
    const made = `org_${base32(randomBytes(13)).slice(0, 20)}`;
    await this.deps.db
      .update(tenants)
      .set({ passportOrgId: made })
      .where(and(eq(tenants.id, tenantId), isNull(tenants.passportOrgId)));
    const [again] = await this.deps.db
      .select({ id: tenants.passportOrgId })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return { id: again!.id!, name: row.name };
  }

  // What a passport for this agent would say now. `audience`, `id` and the
  // times are filled in when one is issued.
  private async statement(
    tenantId: string,
    agentKey: string,
    now: Date,
  ): Promise<Omit<Passport, 'id' | 'issuedAt' | 'expiresAt' | 'audience' | 'keyBound'>> {
    const { db } = this.deps;
    const org = await this.org(tenantId);
    const [agent] = await db
      .select()
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.key, agentKey)));
    if (!agent) throw new NotFoundError('agent');
    if (agent.status !== 'active') {
      throw new ConflictError('This agent is not active, so it gets no passport');
    }
    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    if (tenant!.killSwitch) {
      throw new ConflictError('The kill switch is on, so no agent gets a passport');
    }
    const [policy] = await db
      .select({ version: policies.version, activatedAt: policies.activatedAt })
      .from(policies)
      .where(and(eq(policies.tenantId, tenantId), eq(policies.active, true)))
      .limit(1);
    const [test] = await db
      .select()
      .from(attackTests)
      .where(eq(attackTests.tenantId, tenantId))
      .orderBy(desc(attackTests.ranAt))
      .limit(1);
    const since = new Date(now.getTime() - RECORD_DAYS * 86_400_000);
    const outcomes = await db
      .select({ outcome: decisions.outcome, n: sql<number>`count(*)::int` })
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          eq(decisions.agentId, agent.id),
          gte(decisions.createdAt, since),
        ),
      )
      .groupBy(decisions.outcome);
    const of = (o: string) => outcomes.find((r) => r.outcome === o)?.n ?? 0;
    const tested = test
      ? (test.report as { policyVersion?: number | null; holds?: boolean })
      : null;
    return {
      kind: PASSPORT_KIND,
      org,
      agent: {
        name: agent.key,
        title: agent.name,
        registeredAt: agent.createdAt.toISOString(),
      },
      policy: policy
        ? {
            version: policy.version,
            liveSince: policy.activatedAt?.toISOString() ?? null,
          }
        : null,
      controls: {
        boundKeysOnly: tenant!.boundKeysOnly,
        approvedToolsOnly: tenant!.approvedToolsOnly,
        peopleOnly: tenant!.peopleOnly,
      },
      attackTest: test
        ? {
            pack: test.pack,
            ranAt: test.ranAt.toISOString(),
            policyVersion: tested?.policyVersion ?? null,
            passed: test.passed,
            failed: test.failed,
            notRun: test.notRun,
            holds: tested?.holds === true,
            current:
              policy !== undefined && (tested?.policyVersion ?? null) === policy.version,
          }
        : null,
      record: {
        days: RECORD_DAYS,
        decisions: outcomes.reduce((sum, r) => sum + r.n, 0),
        allowed: of('allow'),
        held: of('ask_human'),
        blocked: of('block'),
      },
    };
  }

  // What a passport for this agent would say, unsigned, for the dashboard.
  async preview(tenantId: string, agentKey: string) {
    return this.statement(tenantId, agentKey, this.deps.clock());
  }

  // Makes a passport for an agent, to show at one place.
  async issue(
    principal: Principal,
    input: IssuePassport,
  ): Promise<{ passport: string; expiresAt: string; statement: Passport }> {
    const { signer, clock, limiter, db, eventLog } = this.deps;
    if (!signer) throw new NoSigningKeyError();
    const tenantId = principal.tenantId;
    // A key that is held to its agents gets a passport for those only.
    const heldTo = agentsHeldTo(principal);
    if (heldTo && !heldTo.includes(input.agent)) {
      throw new ForbiddenError(
        'agent_not_bound',
        `This ${principal.role} key is not bound to agent "${input.agent}"`,
      );
    }
    if (
      !(await limiter.hit(`passport:${tenantId}:${input.agent}`, ISSUES_A_MINUTE, 60))
    ) {
      throw new DomainError(
        'rate_limited',
        'Too many passports were asked for this agent. Try again in a minute',
        429,
      );
    }
    const now = clock();
    const minutes = input.minutes ?? PASSPORT_DEFAULT_MINUTES;
    const statement: Passport = {
      ...(await this.statement(tenantId, input.agent, now)),
      id: randomBytes(18).toString('base64url'),
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + minutes * 60_000).toISOString(),
      audience: input.audience,
      keyBound: heldTo !== null,
    };
    const signed = await signer.sign(digestOf(statement));
    await db.transaction((tx) =>
      eventLog.append(tx, now, {
        tenantId,
        type: 'passport.issued',
        decisionId: null,
        payload: {
          passport_id: statement.id,
          agent: input.agent,
          audience: input.audience,
          expires_at: statement.expiresAt,
          key_bound: statement.keyBound,
          key_id: principal.keyId,
        },
      }),
    );
    return {
      passport: encode(statement, {
        algorithm: signed.algorithm,
        keyId: signed.keyId,
        signature: signed.signature,
      }),
      expiresAt: statement.expiresAt,
      statement,
    };
  }

  // ---- The admitting side.

  // Whether a passport is this server's own, still in date, made for this
  // place, and its holder still able to act. Not yet whether this
  // organisation admits it.
  private async verify(
    value: string,
    expectedAudience: string | null,
    now: Date,
  ): Promise<Checked> {
    const decoded = decode(value);
    if (!decoded) return { admitted: false, reason: 'malformed', passport: null };
    const { passport, signature } = decoded;
    const refuse = (reason: Refusal): Checked => ({ admitted: false, reason, passport });

    const [key] = await this.deps.keys.find([signature.keyId]);
    if (!key || key.algorithm !== signature.algorithm) return refuse('unknown_key');
    const good = verifySignature(
      key.algorithm,
      createPublicKey(key.publicKeyPem),
      digestOf(passport).toString('hex'),
      signature.signature,
    );
    if (!good) return refuse('bad_signature');

    const at = now.getTime();
    if (new Date(passport.expiresAt).getTime() <= at) return refuse('expired');
    if (new Date(passport.issuedAt).getTime() > at + SKEW_MS) {
      return refuse('not_yet_valid');
    }
    if (expectedAudience !== null && passport.audience !== expectedAudience) {
      return refuse('wrong_audience');
    }

    // The holder as it is now, not as it was when the passport was signed:
    // a stopped agent stops being admitted at once.
    const [holder] = rowsOf<{ kill_switch: boolean; agent_status: string }>(
      await this.deps.db.execute(
        sql`select * from riskbound_passport_holder(${passport.org.id}, ${passport.agent.name})`,
      ),
    );
    if (!holder || holder.kill_switch || holder.agent_status !== 'active') {
      return refuse('holder_stopped');
    }
    return { admitted: true, passport };
  }

  // Checks a passport shown to this organisation, applies its own list, and
  // records the first time each passport is seen.
  async check(
    tenantId: string,
    input: { passport: string; audience: string | null },
  ): Promise<Checked> {
    const { db, clock, limiter } = this.deps;
    if (!(await limiter.hit(`passport-check:${tenantId}`, CHECKS_A_MINUTE, 60))) {
      throw new DomainError(
        'rate_limited',
        'Too many passports were shown. Try again in a minute',
        429,
      );
    }
    const now = clock();
    let checked = await this.verify(input.passport, input.audience, now);
    if (checked.admitted) {
      const [tenant] = await db
        .select({ mode: tenants.admitPassports })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      if (!tenant || tenant.mode === 'none') {
        checked = {
          admitted: false,
          reason: 'not_admitting',
          passport: checked.passport,
        };
      } else {
        const [listed] = await db
          .select({ id: admittedOrgs.id })
          .from(admittedOrgs)
          .where(
            and(
              eq(admittedOrgs.tenantId, tenantId),
              eq(admittedOrgs.orgId, checked.passport.org.id),
              isNull(admittedOrgs.removedAt),
            ),
          );
        if (!listed) {
          checked = {
            admitted: false,
            reason: 'org_not_listed',
            passport: checked.passport,
          };
        }
      }
    }
    // Last, the organisation's own rules, when it enforces them. Rules that
    // cannot be read refuse: a broken rule must not admit.
    if (checked.admitted) {
      const [own] = await db
        .select({ rules: requirements.rules, enforce: requirements.enforce })
        .from(requirements)
        .where(eq(requirements.tenantId, tenantId));
      if (own?.enforce) {
        const rules = rulesSchema.safeParse(own.rules);
        const unmet = rules.success
          ? evaluate(rules.data, checked.passport, now).unmet
          : ['unreadable_rules'];
        if (unmet.length > 0) {
          checked = {
            admitted: false,
            reason: 'requirements_not_met',
            passport: checked.passport,
            unmet,
          };
        }
      }
    }
    await this.remember(tenantId, checked, now);
    return checked;
  }

  // One row and one event for each passport, the first time it is shown. A
  // passport nobody can read, or one whose signature fails, leaves no row:
  // what it says about itself cannot be believed.
  private async remember(tenantId: string, checked: Checked, now: Date): Promise<void> {
    const passport = checked.passport;
    if (!passport) return;
    if (
      !checked.admitted &&
      (checked.reason === 'unknown_key' || checked.reason === 'bad_signature')
    ) {
      return;
    }
    const reason = checked.admitted ? null : checked.reason;
    const unmet = checked.admitted ? null : (checked.unmet ?? null);
    await this.deps.db.transaction(async (tx) => {
      const saved = await tx
        .insert(passportsSeen)
        .values({
          tenantId,
          passportId: passport.id,
          orgId: passport.org.id,
          orgName: passport.org.name.slice(0, 200),
          agent: passport.agent.name.slice(0, 200),
          admitted: checked.admitted,
          reason,
          unmet,
          firstSeenAt: now,
          expiresAt: new Date(passport.expiresAt),
        })
        .onConflictDoNothing()
        .returning({ id: passportsSeen.passportId });
      if (saved.length !== 1) return;
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'passport.presented',
        decisionId: null,
        payload: {
          passport_id: passport.id,
          org_id: passport.org.id,
          org_name: passport.org.name,
          agent: passport.agent.name,
          audience: passport.audience,
          admitted: checked.admitted,
          reason,
          ...(unmet ? { unmet } : {}),
        },
      });
    });
  }

  async admission(tenantId: string) {
    const { db } = this.deps;
    const [tenant] = await db
      .select({ mode: tenants.admitPassports })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new NotFoundError('tenant');
    const orgs = await db
      .select()
      .from(admittedOrgs)
      .where(and(eq(admittedOrgs.tenantId, tenantId), isNull(admittedOrgs.removedAt)))
      .orderBy(asc(admittedOrgs.addedAt));
    const seen = await db
      .select()
      .from(passportsSeen)
      .where(eq(passportsSeen.tenantId, tenantId))
      .orderBy(desc(passportsSeen.firstSeenAt))
      .limit(50);
    return {
      available: this.available,
      mode: tenant.mode,
      orgs: orgs.map((o) => ({
        orgId: o.orgId,
        label: o.label,
        addedAt: o.addedAt.toISOString(),
        addedBy: o.addedBy,
      })),
      seen: seen.map((s) => ({
        passportId: s.passportId,
        orgId: s.orgId,
        orgName: s.orgName,
        agent: s.agent,
        admitted: s.admitted,
        reason: s.reason,
        unmet: s.unmet ?? [],
        firstSeenAt: s.firstSeenAt.toISOString(),
      })),
    };
  }

  async setAdmission(tenantId: string, mode: 'none' | 'listed', actor: string) {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [tenant] = await tx
        .select({ mode: tenants.admitPassports })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        // The same lock the evidence log takes (see EventLog.append).
        .for('no key update');
      if (!tenant) throw new NotFoundError('tenant');
      if (tenant.mode === mode) return;
      await tx
        .update(tenants)
        .set({ admitPassports: mode })
        .where(eq(tenants.id, tenantId));
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'passport.admission_changed',
        decisionId: null,
        payload: { change: 'mode', mode, actor },
      });
    });
    return this.admission(tenantId);
  }

  async admitOrg(tenantId: string, input: AdmitOrg, actor: string) {
    const now = this.deps.clock();
    const own = await this.org(tenantId);
    if (own.id === input.org_id) {
      throw new InvalidInputError(
        'That is your own organisation. Your own agents use their own keys',
      );
    }
    await this.deps.db.transaction(async (tx) => {
      await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .for('no key update');
      const live = await tx
        .select({ orgId: admittedOrgs.orgId })
        .from(admittedOrgs)
        .where(and(eq(admittedOrgs.tenantId, tenantId), isNull(admittedOrgs.removedAt)));
      if (live.some((o) => o.orgId === input.org_id)) {
        throw new ConflictError('That organisation is already on the list');
      }
      if (live.length >= MAX_ADMITTED) {
        throw new ConflictError(`At most ${MAX_ADMITTED} organisations can be listed`);
      }
      await tx.insert(admittedOrgs).values({
        tenantId,
        orgId: input.org_id,
        label: input.label,
        addedAt: now,
        addedBy: actor,
      });
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'passport.admission_changed',
        decisionId: null,
        payload: { change: 'added', org_id: input.org_id, label: input.label, actor },
      });
    });
    return this.admission(tenantId);
  }

  async removeOrg(tenantId: string, id: string, actor: string) {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const gone = await tx
        .update(admittedOrgs)
        .set({ removedAt: now })
        .where(
          and(
            eq(admittedOrgs.tenantId, tenantId),
            eq(admittedOrgs.orgId, id),
            isNull(admittedOrgs.removedAt),
          ),
        )
        .returning({ id: admittedOrgs.id });
      if (gone.length === 0) throw new NotFoundError('organisation');
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'passport.admission_changed',
        decisionId: null,
        payload: { change: 'removed', org_id: id, actor },
      });
    });
    return this.admission(tenantId);
  }
}

// Lower-case base32, with no padding.
function base32(bytes: Buffer): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) {
    out += alphabet[parseInt(bits.slice(i, i + 5), 2)];
  }
  return out;
}
