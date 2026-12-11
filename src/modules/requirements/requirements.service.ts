import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { ConflictError, DomainError, NotFoundError } from '../../common/errors';
import { rowsOf } from '../../db/rows';
import { requirements, tenants } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import type { RateLimiter } from '../limits/rate-limiter';
import type { PassportService } from '../passport/passport.service';
import { describe, evaluate, rulesSchema, type Rules, type RuleResult } from './rules';

export const REQUIREMENTS = Symbol('REQUIREMENTS');

// Said wherever published rules are shown.
export const REQUIREMENTS_NOTE =
  'These are the rules one organisation set for agents it admits. The name is what it typed and nobody checked it. Meeting the rules shows what a passport states about an agent and its organisation. It is not a certification, and it says nothing about what the agent will do.';

// Reads of published rules, and checks against them, in a minute.
const READS_A_MINUTE = 600;
const CHECKS_A_MINUTE = 60;

const actor = z.string().trim().min(1).max(120).optional();

export const setRequirementsSchema = z.object({
  rules: rulesSchema,
  enforce: z.boolean(),
  actor,
});
export type SetRequirements = z.infer<typeof setRequirementsSchema>;

export const publishRequirementsSchema = z.object({
  // The name shown with the rules, such as the company.
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\r\n\t<>]+$/, 'one line, with no angle brackets'),
  actor,
});
export type PublishRequirements = z.infer<typeof publishRequirementsSchema>;

export const checkOwnSchema = z.object({ agent: z.string().min(1).max(120) });

export const publicIdSchema = z.string().regex(/^rbq_[A-Za-z0-9_-]{16}$/);

export interface RequirementsView {
  rules: Rules;
  // The rules in words, in a fixed order.
  asks: { rule: string; asks: string }[];
  enforce: boolean;
  published: { id: string; name: string; at: string } | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

type Row = typeof requirements.$inferSelect;

// A stored row may be older than the rule list. Anything it holds that is
// no longer a rule is dropped, never an error.
function rulesOf(stored: unknown): Rules {
  const parsed = rulesSchema.strip().safeParse(stored ?? {});
  return parsed.success ? parsed.data : {};
}

function view(row: Row | undefined): RequirementsView {
  const rules = rulesOf(row?.rules);
  return {
    rules,
    asks: describe(rules),
    enforce: row?.enforce ?? false,
    published:
      row?.publicId && row.publishedAt
        ? {
            id: row.publicId,
            name: row.publicName ?? '',
            at: row.publishedAt.toISOString(),
          }
        : null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

// Requirements (docs/adr/0045): what an organisation asks of an outside
// agent before it admits it, as rules read against the agent's passport.
// Enforced, they refuse a passport that does not meet them. Published,
// anyone with the link can read them, and another organisation can check
// its own agent against them before it tries.
export class RequirementsService {
  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      limiter: RateLimiter;
      passports: PassportService;
    },
  ) {}

  async get(tenantId: string): Promise<RequirementsView> {
    const [row] = await this.deps.db
      .select()
      .from(requirements)
      .where(eq(requirements.tenantId, tenantId));
    return view(row);
  }

  async set(
    tenantId: string,
    input: SetRequirements,
    by: string,
  ): Promise<RequirementsView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    return db.transaction(async (tx) => {
      // The same lock the evidence log takes (see EventLog.append).
      await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .for('no key update');
      const [row] = await tx
        .insert(requirements)
        .values({
          tenantId,
          rules: input.rules,
          enforce: input.enforce,
          updatedAt: now,
          updatedBy: by,
        })
        .onConflictDoUpdate({
          target: requirements.tenantId,
          set: {
            rules: input.rules,
            enforce: input.enforce,
            updatedAt: now,
            updatedBy: by,
          },
        })
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'requirements.changed',
        decisionId: null,
        payload: { rules: input.rules, enforce: input.enforce, actor: by },
      });
      return view(row);
    });
  }

  // Makes the rules readable by anyone who holds the link, under a name the
  // organisation gives. Publishing again keeps the link and changes the name.
  async publish(
    tenantId: string,
    input: PublishRequirements,
    by: string,
  ): Promise<RequirementsView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(requirements)
        .where(eq(requirements.tenantId, tenantId))
        .for('update');
      if (!row || describe(rulesOf(row.rules)).length === 0) {
        throw new ConflictError('Set at least one rule before you publish them');
      }
      const publicId = row.publicId ?? `rbq_${randomBytes(12).toString('base64url')}`;
      const [next] = await tx
        .update(requirements)
        .set({ publicId, publicName: input.name, publishedAt: row.publishedAt ?? now })
        .where(eq(requirements.tenantId, tenantId))
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'requirements.published',
        decisionId: null,
        payload: { on: true, public_id: publicId, name: input.name, actor: by },
      });
      return view(next);
    });
  }

  // Takes the rules down. The link stops working at once.
  async unpublish(tenantId: string, by: string): Promise<RequirementsView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(requirements)
        .where(eq(requirements.tenantId, tenantId))
        .for('update');
      if (!row?.publicId) return view(row);
      const [next] = await tx
        .update(requirements)
        .set({ publicId: null, publicName: null, publishedAt: null })
        .where(eq(requirements.tenantId, tenantId))
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'requirements.published',
        decisionId: null,
        payload: { on: false, public_id: row.publicId, actor: by },
      });
      return view(next);
    });
  }

  // Published rules, for anyone who holds the link. No key, no tenant.
  async published(publicId: string) {
    if (!(await this.deps.limiter.hit('requirements-read', READS_A_MINUTE, 60))) {
      throw new DomainError('rate_limited', 'Too many reads. Try again in a minute', 429);
    }
    const row = await this.find(publicId);
    return {
      id: publicId,
      name: row.name,
      rules: row.rules,
      asks: describe(row.rules),
      // Whether the organisation refuses a passport that does not meet them.
      enforced: row.enforce,
      publishedAt: row.publishedAt,
      updatedAt: row.updatedAt,
      note: REQUIREMENTS_NOTE,
    };
  }

  // Reads what a passport for one of the caller's own agents would state
  // now against another organisation's published rules. Nothing is signed,
  // shown to the other side or recorded there.
  async checkOwn(
    tenantId: string,
    publicId: string,
    agent: string,
  ): Promise<{
    id: string;
    name: string;
    agent: string;
    met: boolean;
    results: RuleResult[];
    note: string;
  }> {
    if (
      !(await this.deps.limiter.hit(
        `requirements-check:${tenantId}`,
        CHECKS_A_MINUTE,
        60,
      ))
    ) {
      throw new DomainError(
        'rate_limited',
        'Too many checks. Try again in a minute',
        429,
      );
    }
    const row = await this.find(publicId);
    const statement = await this.deps.passports.preview(tenantId, agent);
    // A preview is asked for with no key of the agent's. See the note.
    const { met, results } = evaluate(
      row.rules,
      { ...statement, keyBound: true },
      this.deps.clock(),
    );
    return {
      id: publicId,
      name: row.name,
      agent,
      met,
      results,
      note: 'Worked out from what a passport for this agent would state now. A passport asked for with a key bound to the agent says so; this check assumes it is. The other organisation may also need to put yours on its list.',
    };
  }

  private async find(publicId: string) {
    if (!publicIdSchema.safeParse(publicId).success)
      throw new NotFoundError('requirements');
    const [row] = rowsOf<{
      public_name: string;
      rules: unknown;
      enforce: boolean;
      published_at: string | Date;
      updated_at: string | Date;
    }>(
      await this.deps.db.execute(
        sql`select * from riskbound_published_requirements(${publicId})`,
      ),
    );
    if (!row) throw new NotFoundError('requirements');
    return {
      name: row.public_name,
      rules: rulesOf(row.rules),
      enforce: row.enforce,
      publishedAt: new Date(row.published_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }
}
