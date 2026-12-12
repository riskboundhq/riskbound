import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import {
  ConflictError,
  DomainError,
  NotFoundError,
  UnauthenticatedError,
} from '../../common/errors';
import { createTenant, TenantExistsError } from '../../db/create-tenant';
import { rowsOf } from '../../db/rows';
import type { Db } from '../../db/types';
import { firstPersonSchema } from '../people/people.service';
import { isoOrNull } from '../../common/iso';

export const INVITES = Symbol('INVITES');

export const createInviteSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  company: z.string().trim().min(1).max(200),
  // For self-serve sign-up: refuse when an open invite for this address was
  // made within this many minutes, so the form cannot be used to send mail
  // to one address over and over. The operator's own invites leave it out.
  cooldown_minutes: z.number().int().min(1).max(1440).optional(),
});
export type CreateInvite = z.infer<typeof createInviteSchema>;

export const acceptInviteSchema = z.object({
  // The name of the organisation, which becomes the tenant's name.
  organisation: z.string().trim().min(1).max(200),
  // The person making the organisation, who becomes its first admin and
  // signs in with this password from then on (docs/adr/0046). Left out, the
  // organisation starts with its admin key alone, as before.
  person: firstPersonSchema.optional(),
});
export type AcceptInvite = z.infer<typeof acceptInviteSchema>;

// An invite is good for this long.
export const INVITE_TTL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

export class InviteTooSoonError extends DomainError {
  constructor() {
    super(
      'too_many_requests',
      'A link was sent to this address a moment ago. Check your inbox, or try again later.',
      429,
    );
  }
}

// At most this many self-serve invites an hour, for the whole server.
export const SELF_SERVE_HOURLY_CAP = 200;
const HOUR_MS = 60 * 60 * 1000;

export class InviteGoneError extends DomainError {
  constructor(message: string) {
    super('invite_gone', message, 410);
  }
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

export interface WaitlistEntry {
  email: string;
  company: string;
  source: string | null;
  // What the website said about the sign-up (docs/adr/0022, addendum).
  country: string | null;
  intent: string | null;
  referrer: string | null;
  landing: string | null;
  campaign: string | null;
  joined_at: string;
  status: 'waiting' | 'invited' | 'invite_expired' | 'accepted';
  invited_at: string | null;
  invite_expires_at: string | null;
  accepted_at: string | null;
}

// Invites, for a hosted Riskbound (docs/adr/0023). The operator reads the
// waitlist and invites a signup; the person opens the link and makes their
// organisation, which creates the tenant and its first admin key.
//
// The operator's routes need the operator key. The invite routes need the
// token, which only the invited person has. All of it is off unless
// WAITLIST=on and RISKBOUND_OPERATOR_KEY is set.
export class InvitesService {
  private readonly operatorKeyHash: Buffer | null;
  private selfServe: number[] = [];

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    enabled: boolean,
    operatorKey: string | undefined,
  ) {
    this.operatorKeyHash = enabled && operatorKey ? sha256(operatorKey) : null;
  }

  private ensureOn(): void {
    if (!this.operatorKeyHash) throw new NotFoundError('The page');
  }

  // Checks an `Authorization: Bearer <operator key>` header.
  requireOperator(authorization: string | undefined): void {
    this.ensureOn();
    const given = /^Bearer (.+)$/.exec(authorization ?? '')?.[1];
    if (!given || !timingSafeEqual(sha256(given), this.operatorKeyHash!)) {
      throw new UnauthenticatedError('The operator key is missing or wrong');
    }
  }

  async waitlist(): Promise<WaitlistEntry[]> {
    this.ensureOn();
    const now = this.clock().getTime();
    const rows = rowsOf<{
      email: string;
      company: string;
      source: string | null;
      country: string | null;
      intent: string | null;
      referrer: string | null;
      landing: string | null;
      campaign: string | null;
      created_at: string | Date;
      invited_at: string | Date | null;
      invite_expires_at: string | Date | null;
      accepted_at: string | Date | null;
    }>(await this.db.execute(sql`select * from riskbound_operator_waitlist()`));
    return rows.map((r) => ({
      email: r.email,
      company: r.company,
      source: r.source,
      country: r.country ?? null,
      intent: r.intent ?? null,
      referrer: r.referrer ?? null,
      landing: r.landing ?? null,
      campaign: r.campaign ?? null,
      joined_at: isoOrNull(r.created_at)!,
      status: r.accepted_at
        ? 'accepted'
        : !r.invited_at
          ? 'waiting'
          : r.invite_expires_at && new Date(r.invite_expires_at).getTime() <= now
            ? 'invite_expired'
            : 'invited',
      invited_at: isoOrNull(r.invited_at),
      invite_expires_at: isoOrNull(r.invite_expires_at),
      accepted_at: isoOrNull(r.accepted_at),
    }));
  }

  // Makes an invite and returns its token, once. Only the token's hash is
  // kept. Inviting the same address again makes a second, separate invite.
  async create(input: CreateInvite): Promise<{ token: string; expires_at: string }> {
    this.ensureOn();
    if (input.cooldown_minutes !== undefined) {
      const now = this.clock().getTime();
      this.selfServe = this.selfServe.filter((t) => now - t < HOUR_MS);
      if (this.selfServe.length >= SELF_SERVE_HOURLY_CAP) throw new InviteTooSoonError();
      const since = new Date(now - input.cooldown_minutes * 60 * 1000);
      const [recent] = rowsOf<{ recent: boolean }>(
        await this.db.execute(
          sql`select riskbound_recent_invite(${input.email}, ${since.toISOString()}::timestamptz) as recent`,
        ),
      );
      if (recent?.recent) throw new InviteTooSoonError();
      this.selfServe.push(now);
    }
    const token = `rbi_${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(this.clock().getTime() + INVITE_TTL_DAYS * DAY_MS);
    await this.db.execute(
      sql`select riskbound_create_invite(${input.email}, ${input.company}, ${sha256(token).toString('hex')}, ${expiresAt.toISOString()}::timestamptz)`,
    );
    return { token, expires_at: expiresAt.toISOString() };
  }

  private async state(token: string) {
    this.ensureOn();
    const [row] = rowsOf<{
      email: string;
      company: string;
      expires_at: string | Date;
      accepted_at: string | Date | null;
    }>(
      await this.db.execute(
        sql`select * from riskbound_invite_state(${sha256(token).toString('hex')})`,
      ),
    );
    if (!row) throw new NotFoundError('The invite');
    if (row.accepted_at) throw new InviteGoneError('This invite has already been used.');
    if (new Date(row.expires_at).getTime() <= this.clock().getTime()) {
      throw new InviteGoneError('This invite has expired. Ask for a new one.');
    }
    return row;
  }

  // What the invite page shows before the person accepts.
  async look(
    token: string,
  ): Promise<{ email: string; company: string; expires_at: string }> {
    const row = await this.state(token);
    return {
      email: row.email,
      company: row.company,
      expires_at: isoOrNull(row.expires_at)!,
    };
  }

  // Makes the tenant and its first admin key. The key is returned once.
  async accept(
    token: string,
    input: AcceptInvite,
  ): Promise<{ tenant_id: string; admin_key: string; email: string }> {
    const invite = await this.state(token);
    const hash = sha256(token).toString('hex');
    const tenantId = randomUUID();
    // Claim first, so two accepts at once cannot both make a tenant.
    const [claim] = rowsOf<{ ok: boolean }>(
      await this.db.execute(
        sql`select riskbound_claim_invite(${hash}, ${tenantId}::uuid) as ok`,
      ),
    );
    if (!claim?.ok) throw new InviteGoneError('This invite has already been used.');
    try {
      const made = await createTenant(this.db, input.organisation, {
        tenantId,
        keyName: 'first admin key (invite)',
      });
      return { tenant_id: made.tenantId, admin_key: made.adminKey, email: invite.email };
    } catch (err) {
      await this.db.execute(
        sql`select riskbound_release_invite(${hash}, ${tenantId}::uuid)`,
      );
      if (err instanceof TenantExistsError) {
        throw new ConflictError(
          'An organisation with that name already exists. Choose another.',
        );
      }
      throw err;
    }
  }
}
