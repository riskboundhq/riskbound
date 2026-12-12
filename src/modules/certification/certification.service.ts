import { randomBytes } from 'node:crypto';
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { ConflictError, ForbiddenError, NotFoundError } from '../../common/errors';
import { attackTests, certificates, decisions, policies, tenants } from '../../db/schema';
import { rowsOf } from '../../db/rows';
import { runWithTenant } from '../../db/tenant-scope';
import type { Db } from '../../db/types';
import type { Principal } from '../auth/api-keys.service';
import type { EventLog } from '../decisions/event-log';
import type { EventSigner } from '../evidence/signer';
import {
  ASKS,
  CRITERIA,
  evaluate,
  STANDARD,
  type CriterionId,
  type CriterionResult,
  type Facts,
} from './standard';
import { signDocument } from '../evidence/sign-document';

export const CERTIFICATION = Symbol('CERTIFICATION');

export const CERTIFICATE_KIND = 'riskbound-certificate';
export const SIGNED_MESSAGE =
  'the 32 bytes of the SHA-256 of the canonical JSON of statement (keys sorted at every level)';

// A public page checks the standard again when its last check is older
// than this. The directory does the same for a few entries at a time.
const PAGE_STALE_MS = 5 * 60 * 1000;
const LIST_STALE_MS = 6 * 3600 * 1000;
const LIST_RECHECKS = 20;
// An entry whose last check is older than this is left out of the
// directory until it has been checked again.
const LIST_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export const issueSchema = z.object({
  // The name on the certificate. It is printed on a public page, so it may
  // not carry a link.
  name: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .refine((v) => !/https?:|www\.|\/\//i.test(v), 'must not contain a web address'),
  actor: z.string().trim().min(1).max(120).optional(),
});
export type IssueCertificate = z.infer<typeof issueSchema>;

export const listSchema = z.object({
  on: z.boolean(),
  actor: z.string().trim().min(1).max(120).optional(),
});
export type ListCertificate = z.infer<typeof listSchema>;

type Row = typeof certificates.$inferSelect;

export interface CertificateView {
  id: string;
  name: string;
  domain: string;
  standard: string;
  issuedAt: string;
  issuedBy: string;
  status: 'certified' | 'lapsed';
  checkedAt: string;
  failing: string[];
  listed: boolean;
}

const view = (row: Row): CertificateView => ({
  id: row.publicId,
  name: row.name,
  domain: row.domain,
  standard: row.standard,
  issuedAt: row.issuedAt.toISOString(),
  issuedBy: row.issuedBy,
  status: row.status,
  checkedAt: row.checkedAt.toISOString(),
  failing: row.failing,
  listed: row.listedAt !== null,
});

// Riskbound Certified (docs/adr/0049). An organisation that meets the
// published standard is issued a certificate with a public page. The
// standard is checked again whenever the certificate is looked at, so the
// certificate lapses when a criterion stops holding and is restored when
// all hold again.
export class CertificationService {
  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      // Null on a server with no signing key. Nothing is issued there:
      // nobody could check a certificate that is shown.
      signer: EventSigner | null;
    },
  ) {}

  // What the standard reads, for the tenant in scope.
  private async facts(db: Db, tenantId: string, now: Date): Promise<Facts> {
    const [tenant] = await db
      .select({
        boundKeysOnly: tenants.boundKeysOnly,
        approvedToolsOnly: tenants.approvedToolsOnly,
        peopleOnly: tenants.peopleOnly,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    const [policy] = await db
      .select({ version: policies.version })
      .from(policies)
      .where(and(eq(policies.tenantId, tenantId), eq(policies.active, true)))
      .limit(1);
    const [test] = await db
      .select({ ranAt: attackTests.ranAt, report: attackTests.report })
      .from(attackTests)
      .where(eq(attackTests.tenantId, tenantId))
      .orderBy(desc(attackTests.ranAt))
      .limit(1);
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const [count] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(decisions)
      .where(and(eq(decisions.tenantId, tenantId), gte(decisions.createdAt, since)));
    const tested = test
      ? (test.report as { policyVersion?: number | null; holds?: boolean })
      : null;
    return {
      policyVersion: policy?.version ?? null,
      attackTest: test
        ? {
            ranAt: test.ranAt.toISOString(),
            holds: tested?.holds === true,
            policyVersion: tested?.policyVersion ?? null,
          }
        : null,
      boundKeysOnly: tenant?.boundKeysOnly ?? false,
      approvedToolsOnly: tenant?.approvedToolsOnly ?? false,
      peopleOnly: tenant?.peopleOnly ?? false,
      decisions30d: count?.n ?? 0,
    };
  }

  private async live(db: Db, tenantId: string): Promise<Row | undefined> {
    const [row] = await db
      .select()
      .from(certificates)
      .where(and(eq(certificates.tenantId, tenantId), isNull(certificates.withdrawnAt)));
    return row;
  }

  // Checks the standard again for a certificate and records what it found.
  // A change from certified to lapsed, or back, is an event.
  private async recheck(
    tenantId: string,
    row: Row,
    now: Date,
  ): Promise<{ row: Row; results: CriterionResult[] }> {
    const { db, eventLog } = this.deps;
    return db.transaction(async (tx) => {
      const { met, results, failing } = evaluate(
        await this.facts(tx, tenantId, now),
        now,
      );
      const status = met ? 'certified' : 'lapsed';
      const [updated] = await tx
        .update(certificates)
        .set({
          status,
          checkedAt: now,
          failing,
          // A lapsed certificate is taken out of the directory. It is not
          // put back by itself: listing is the organisation's choice.
          ...(status === 'lapsed' ? { listedAt: null } : {}),
        })
        .where(and(eq(certificates.tenantId, tenantId), eq(certificates.id, row.id)))
        .returning();
      if (status !== row.status) {
        await eventLog.append(tx, now, {
          tenantId,
          type: status === 'lapsed' ? 'certificate.lapsed' : 'certificate.restored',
          decisionId: null,
          payload: { public_id: row.publicId, standard: row.standard, failing },
        });
      }
      return { row: updated!, results };
    });
  }

  // Where the organisation stands against the standard now, and its
  // certificate if it holds one.
  async status(tenantId: string): Promise<{
    standard: string;
    met: boolean;
    results: CriterionResult[];
    canSign: boolean;
    certificate: CertificateView | null;
  }> {
    const now = this.deps.clock();
    const held = await this.live(this.deps.db, tenantId);
    if (held) {
      const { row, results } = await this.recheck(tenantId, held, now);
      return {
        standard: STANDARD,
        met: row.status === 'certified',
        results,
        canSign: this.deps.signer !== null,
        certificate: view(row),
      };
    }
    const { met, results } = evaluate(await this.facts(this.deps.db, tenantId, now), now);
    return {
      standard: STANDARD,
      met,
      results,
      canSign: this.deps.signer !== null,
      certificate: null,
    };
  }

  // Issues a certificate. Only to a person signed in as themselves, since
  // the certificate names the domain of their address, and only when every
  // criterion holds.
  async issue(
    principal: Principal,
    input: IssueCertificate,
    actor: string,
  ): Promise<CertificateView> {
    const { db, eventLog, clock, signer } = this.deps;
    const tenantId = principal.tenantId;
    if (!signer) {
      throw new ConflictError(
        'This server does not sign, so nobody could check a certificate it issued.',
      );
    }
    const email = principal.person?.email ?? '';
    const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
    if (!principal.person || !domain || !domain.includes('.')) {
      throw new ForbiddenError(
        'not_a_person',
        'Sign in as yourself to ask for a certificate. It names the domain of your address',
      );
    }
    const now = clock();
    const { met, failing } = evaluate(await this.facts(db, tenantId, now), now);
    if (!met) {
      throw new ConflictError(
        `The standard is not met yet: ${failing.map((id) => ASKS[id]).join('; ')}.`,
      );
    }
    if (await this.live(db, tenantId)) {
      throw new ConflictError('This organisation already holds a certificate');
    }
    const publicId = `rbc_${randomBytes(12).toString('base64url')}`;
    const statement = {
      kind: CERTIFICATE_KIND,
      version: 1,
      id: publicId,
      standard: STANDARD,
      name: input.name,
      domain,
      issuedAt: now.toISOString(),
      // What was asked, and held, on the day it was issued.
      criteria: CRITERIA.map((id) => ({ id, asks: ASKS[id] })),
    };
    const signature = await signDocument(signer, statement, SIGNED_MESSAGE);
    return db.transaction(async (tx) => {
      const [row] = await tx
        .insert(certificates)
        .values({
          tenantId,
          publicId,
          name: input.name,
          domain,
          standard: STANDARD,
          statement,
          signature,
          issuedAt: now,
          issuedBy: actor,
          status: 'certified',
          checkedAt: now,
          failing: [],
        })
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'certificate.issued',
        decisionId: null,
        payload: {
          public_id: publicId,
          standard: STANDARD,
          name: input.name,
          domain,
          digest_sha256: signature.digestSha256,
          actor,
        },
      });
      return view(row!);
    });
  }

  // Gives the certificate up. Its link stops working at once.
  async withdraw(tenantId: string, actor: string): Promise<void> {
    const { db, eventLog, clock } = this.deps;
    const now = clock();
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(certificates)
        .set({ withdrawnAt: now, listedAt: null })
        .where(and(eq(certificates.tenantId, tenantId), isNull(certificates.withdrawnAt)))
        .returning();
      if (!row) throw new NotFoundError('certificate');
      await eventLog.append(tx, now, {
        tenantId,
        type: 'certificate.withdrawn',
        decisionId: null,
        payload: { public_id: row.publicId, actor },
      });
    });
  }

  // Puts the certificate in the public directory, or takes it out.
  async setListed(
    tenantId: string,
    input: { on: boolean },
    actor: string,
  ): Promise<CertificateView> {
    const { db, eventLog, clock } = this.deps;
    const now = clock();
    const held = await this.live(db, tenantId);
    if (!held) throw new NotFoundError('certificate');
    // The standard is checked first, so a lapsed one is never listed.
    const { row: checked } = await this.recheck(tenantId, held, now);
    if (input.on && checked.status !== 'certified') {
      throw new ConflictError(
        'A lapsed certificate cannot be listed. Meet the standard again first',
      );
    }
    if ((checked.listedAt !== null) === input.on) return view(checked);
    return db.transaction(async (tx) => {
      const [row] = await tx
        .update(certificates)
        .set({ listedAt: input.on ? now : null })
        .where(and(eq(certificates.tenantId, tenantId), eq(certificates.id, checked.id)))
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'certificate.listed',
        decisionId: null,
        payload: { public_id: checked.publicId, on: input.on, actor },
      });
      return view(row!);
    });
  }

  // ---- For anyone. No key, and no tenant in the answer.

  // The certificate behind a public link, with the standard checked again
  // if the last check is not fresh. Each criterion says only whether it
  // holds: the organisation's own numbers stay its own.
  async published(publicId: string) {
    const [found] = rowsOf<{ id: string; tenant_id: string; checked_at: string | Date }>(
      await this.deps.db.execute(
        sql`select id, tenant_id, checked_at from riskbound_find_certificate(${publicId})`,
      ),
    );
    if (!found) throw new NotFoundError('certificate');
    const tenantId = found.tenant_id;
    const now = this.deps.clock();
    return runWithTenant(tenantId, async () => {
      let row = await this.live(this.deps.db, tenantId);
      if (!row || row.publicId !== publicId) throw new NotFoundError('certificate');
      let failing = row.failing as string[];
      if (now.getTime() - row.checkedAt.getTime() > PAGE_STALE_MS) {
        const checked = await this.recheck(tenantId, row, now);
        row = checked.row;
        failing = row.failing;
      }
      return {
        id: row.publicId,
        name: row.name,
        domain: row.domain,
        standard: row.standard,
        issuedAt: row.issuedAt.toISOString(),
        status: row.status,
        checkedAt: row.checkedAt.toISOString(),
        listed: row.listedAt !== null,
        criteria: CRITERIA.map((id) => ({
          id,
          asks: ASKS[id],
          met: !failing.includes(id),
        })),
        statement: row.statement,
        signature: row.signature,
      };
    });
  }

  private async listedRows() {
    return rowsOf<{
      id: string;
      tenant_id: string;
      public_id: string;
      name: string;
      domain: string;
      standard: string;
      issued_at: string | Date;
      status: string;
      checked_at: string | Date;
    }>(await this.deps.db.execute(sql`select * from riskbound_listed_certificates()`));
  }

  // The public directory: certificates their organisations chose to list,
  // that hold as of their last check. It only reads. recheckListed keeps
  // the checks fresh, and an entry whose check is too old drops out.
  async listed() {
    const rows = await this.listedRows();
    const now = this.deps.clock();
    return rows
      .filter(
        (r) =>
          r.status === 'certified' &&
          now.getTime() - new Date(r.checked_at).getTime() <= LIST_MAX_AGE_MS,
      )
      .map((r) => ({
        id: r.public_id,
        name: r.name,
        domain: r.domain,
        standard: r.standard,
        issuedAt: new Date(r.issued_at).toISOString(),
        checkedAt: new Date(r.checked_at).toISOString(),
      }));
  }

  // Checks the stalest listed certificates against the standard again, a
  // few at a time. Run on a timer, so a visitor to the directory never
  // causes a write. One organisation failing does not stop the others.
  async recheckListed(): Promise<{ checked: number; failed: number }> {
    const rows = await this.listedRows();
    const now = this.deps.clock();
    const age = (r: { checked_at: string | Date }) =>
      now.getTime() - new Date(r.checked_at).getTime();
    const stale = rows
      .filter((r) => age(r) > LIST_STALE_MS)
      .sort((a, b) => age(b) - age(a))
      .slice(0, LIST_RECHECKS);
    let checked = 0;
    let failed = 0;
    for (const r of stale) {
      try {
        await runWithTenant(r.tenant_id, async () => {
          const row = await this.live(this.deps.db, r.tenant_id);
          if (row) await this.recheck(r.tenant_id, row, now);
        });
        checked += 1;
      } catch (err) {
        // Its entry keeps its old check and drops out when that is too old.
        failed += 1;
        console.warn(
          `certificate ${r.public_id} could not be checked again`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    return { checked, failed };
  }

  // The standard itself, for anyone to read.
  standard(): { standard: string; criteria: { id: CriterionId; asks: string }[] } {
    return {
      standard: STANDARD,
      criteria: CRITERIA.map((id) => ({ id, asks: ASKS[id] })),
    };
  }
}
