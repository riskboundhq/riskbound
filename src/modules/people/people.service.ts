import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, asc, eq, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  InvalidInputError,
  NotFoundError,
  UnauthenticatedError,
} from '../../common/errors';
import { sha256 } from '../../common/hash';
import {
  people,
  personPasskeys,
  personSessions,
  personTokens,
  tenants,
} from '../../db/schema';
import { rowsOf } from '../../db/rows';
import { runWithTenant } from '../../db/tenant-scope';
import type { Db } from '../../db/types';
import type { OperatorReceiver } from '../alerts/notifier';
import type { Principal } from '../auth/api-keys.service';
import {
  PERSON_ROLES,
  SsoRequiredError,
  type Person,
  type PersonRole,
} from '../auth/dashboard-sso';
import type { EventLog } from '../decisions/event-log';
import type { RateLimiter } from '../limits/rate-limiter';
import {
  hashPassword,
  PASSWORD_MAX,
  PASSWORD_MIN,
  spendTime,
  verifyPassword,
} from './password';
import { iso } from '../../common/iso';

export const PEOPLE = Symbol('PEOPLE');

// The issuer written on a session opened with a passkey, where a session
// opened through an identity provider names the provider.
export const LOCAL_ISSUER = 'riskbound';
// A link to add a passkey is good for this long, once. Long enough to be
// handed over by a person, short enough that a forgotten one is dead.
export const PERSON_LINK_HOURS = 24;
// A signed-in browser stays signed in for this long, as with SSO.
export const PERSON_SESSION_HOURS = 12;
// A challenge is good for this long.
const CHALLENGE_MS = 5 * 60 * 1000;
// The most people one organisation can have. A bound, not a plan limit.
export const MAX_PEOPLE = 200;
// The most passkeys one person can have.
export const MAX_PASSKEYS = 10;
// The most link emails one organisation is sent in an hour.
export const LINK_EMAILS_AN_HOUR = 20;
// Wrong passwords in a row before sign-in by password is held for a person,
// and for how long (docs/adr/0046).
export const PASSWORD_TRIES = 5;
export const PASSWORD_HOLD_MINUTES = 15;
// The most password sign-ins tried for one address in a quarter of an
// hour, right or wrong, and the most new links one address can ask for in
// an hour.
export const PASSWORD_TRIES_A_QUARTER = 20;
export const FORGOT_AN_HOUR = 3;

const role = z.enum(PERSON_ROLES);
const token = z.string().min(20).max(200);

export const addPersonSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    // The name is printed in an email, so it may not carry a link.
    .refine((v) => !/https?:|www\.|\/\//i.test(v), 'must not contain a web address'),
  role,
  actor: z.string().trim().min(1).max(120).optional(),
});
export type AddPerson = z.infer<typeof addPersonSchema>;

export const setRoleSchema = z.object({
  role,
  actor: z.string().trim().min(1).max(120).optional(),
});
export type SetRole = z.infer<typeof setRoleSchema>;

export const actorSchema = z.object({
  actor: z.string().trim().min(1).max(120).optional(),
});
export type ActorBody = z.infer<typeof actorSchema>;

export const peopleRuleSchema = z.object({
  on: z.boolean(),
  actor: z.string().trim().min(1).max(120).optional(),
});
export type PeopleRule = z.infer<typeof peopleRuleSchema>;

const email = z.string().trim().toLowerCase().email().max(254);
const newPassword = z
  .string()
  .min(PASSWORD_MIN, `must be at least ${PASSWORD_MIN} characters`)
  .max(PASSWORD_MAX);

export const passwordSignInSchema = z.object({
  email,
  password: z.string().min(1).max(PASSWORD_MAX),
});
export type PasswordSignIn = z.infer<typeof passwordSignInSchema>;

export const linkPasswordSchema = z.object({ link_token: token, password: newPassword });
export type LinkPassword = z.infer<typeof linkPasswordSchema>;

export const forgotSchema = z.object({ email });
export type Forgot = z.infer<typeof forgotSchema>;

export const myPasswordSchema = z.object({
  // Needed when the person already has a password.
  current_password: z.string().min(1).max(PASSWORD_MAX).optional(),
  new_password: newPassword,
});
export type MyPassword = z.infer<typeof myPasswordSchema>;

// The first person of a new organisation: its admin, with a password.
export const firstPersonSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((v) => !/https?:|www\.|\/\//i.test(v), 'must not contain a web address'),
  password: newPassword,
});
export type FirstPerson = z.infer<typeof firstPersonSchema>;

export const linkTokenSchema = z.object({ link_token: token });
export type LinkTokenBody = z.infer<typeof linkTokenSchema>;

// What a browser hands back from a passkey. The library checks its shape in
// full; this keeps a huge body out.
const answer = z
  .object({ id: z.string().regex(/^[A-Za-z0-9_-]{16,1400}$/) })
  .passthrough()
  .refine((v) => JSON.stringify(v).length <= 20_000, 'is too large');

export const signInSchema = z.object({ response: answer });
export type SignInBody = z.infer<typeof signInSchema>;

export const addPasskeySchema = z.object({
  link_token: token.optional(),
  response: answer,
  label: z.string().trim().min(1).max(60).optional(),
});
export type AddPasskeyBody = z.infer<typeof addPasskeySchema>;

export class LinkGoneError extends DomainError {
  constructor(message: string) {
    super('link_gone', message, 410);
  }
}

export class NotSetUpError extends DomainError {
  constructor() {
    super(
      'not_set_up',
      'Sign-in with a passkey is not set up on this server. Set DASHBOARD_URL to the address people open the dashboard at',
      409,
    );
  }
}

export class TooManyTriesError extends DomainError {
  constructor() {
    super(
      'too_many_tries',
      'Too many tries. Wait a quarter of an hour and try again',
      429,
    );
  }
}

export class LastAdminError extends DomainError {
  constructor() {
    super(
      'last_admin',
      'This is the only admin who can sign in. Make another person an admin first, or turn off "people only"',
      409,
    );
  }
}

export interface PersonView {
  id: string;
  email: string;
  name: string;
  role: PersonRole;
  createdAt: string;
  createdBy: string;
  passkeys: {
    id: string;
    label: string | null;
    createdAt: string;
    lastUsedAt: string | null;
  }[];
  // Whether the person has set a password. Never the password.
  hasPassword: boolean;
  // Whether a link to add a passkey is still waiting to be used.
  linkWaiting: boolean;
}

export interface MadeLink {
  // Whether the link was emailed to the person. When it was, nobody else is
  // shown it.
  emailed: boolean;
  // The link itself, once, when it was not emailed: someone has to hand it
  // to the person.
  url: string | null;
  expiresAt: string;
}

export interface OpenedSession {
  token: string;
  expiresAt: string;
  tenantId: string;
  person: Person;
}

type Purpose = 'sign_in' | 'add';
const PURPOSE: Record<Purpose, number> = { sign_in: 1, add: 2 };
const HEAD_BYTES = 23; // 16 random, 6 of expiry, 1 of purpose
const MAC_BYTES = 32;

// People of an organisation who sign in to the dashboard as themselves,
// with a passkey (docs/adr/0040).
//
// An admin adds a person with a role. The person gets a one-time link, adds
// a passkey with it, and from then on signs in with the passkey. A session
// carries the same Person an identity provider's sign-in does, so everything
// that records "the person, whatever the request says" works for both.
//
// This service is the judge of a passkey: it hands out the challenge, checks
// the signature and opens the session. The dashboard only carries messages
// between the browser and here.
export class PeopleService {
  private readonly rp: { origin: string; id: string } | null;
  private secret: Buffer | null = null;

  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      limiter: RateLimiter;
      // The address people open the dashboard at. Null turns passkeys off.
      dashboardUrl: string | null;
      // Whether an identity provider's sign-in is required for a tenant.
      // Where it is, a passkey does not sign in.
      ssoRequired: (tenantId: string) => Promise<boolean>;
      // On a hosted service, where a link is handed over to be emailed.
      receiver?: OperatorReceiver | null;
    },
  ) {
    if (deps.dashboardUrl) {
      const url = new URL(deps.dashboardUrl);
      this.rp = { origin: url.origin, id: url.hostname };
    } else {
      this.rp = null;
    }
  }

  get available(): boolean {
    return this.rp !== null;
  }

  // Whether a person who forgot their password can be emailed a new link
  // by this server. Where it cannot, an admin makes the link.
  get canEmailLinks(): boolean {
    return this.rp !== null && Boolean(this.deps.receiver);
  }

  private site(): { origin: string; id: string } {
    if (!this.rp) throw new NotSetUpError();
    return this.rp;
  }

  // ---- Challenges. A challenge carries its own expiry and signature, so
  // none is stored until one is used.

  private async key(): Promise<Buffer> {
    if (!this.secret) {
      const [row] = rowsOf<{ secret: string }>(
        await this.deps.db.execute(sql`select riskbound_signin_secret() as secret`),
      );
      if (!row?.secret) throw new Error('no sign-in secret');
      this.secret = createHmac('sha256', row.secret)
        .update('riskbound people: challenge v1')
        .digest();
    }
    return this.secret;
  }

  // `binding` ties a challenge to what it is for: the link or the person a
  // passkey is being added for. A challenge made for one does not work for
  // another.
  private async newChallenge(
    purpose: Purpose,
    binding: string,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const head = Buffer.alloc(HEAD_BYTES);
    randomBytes(16).copy(head, 0);
    head.writeUIntBE(this.deps.clock().getTime() + CHALLENGE_MS, 16, 6);
    head[22] = PURPOSE[purpose];
    const mac = createHmac('sha256', await this.key())
      .update(head)
      .update(binding)
      .digest();
    const out = new Uint8Array(HEAD_BYTES + MAC_BYTES);
    out.set(head, 0);
    out.set(mac, HEAD_BYTES);
    return out;
  }

  private async readChallenge(
    value: string,
    purpose: Purpose,
    binding: string,
  ): Promise<{ expiresAt: Date } | null> {
    if (typeof value !== 'string' || value.length > 200) return null;
    const raw = Buffer.from(value, 'base64url');
    if (raw.length !== HEAD_BYTES + MAC_BYTES || raw.toString('base64url') !== value) {
      return null;
    }
    const head = raw.subarray(0, HEAD_BYTES);
    const mac = createHmac('sha256', await this.key())
      .update(head)
      .update(binding)
      .digest();
    if (!timingSafeEqual(raw.subarray(HEAD_BYTES), mac)) return null;
    if (head[22] !== PURPOSE[purpose]) return null;
    const expires = head.readUIntBE(16, 6);
    if (expires <= this.deps.clock().getTime()) return null;
    return { expiresAt: new Date(expires) };
  }

  // ---- For admins.

  async list(tenantId: string): Promise<PersonView[]> {
    const rows = await this.deps.db
      .select()
      .from(people)
      .where(and(eq(people.tenantId, tenantId), isNull(people.removedAt)))
      .orderBy(asc(people.createdAt), asc(people.id));
    const keys = await this.deps.db
      .select()
      .from(personPasskeys)
      .where(and(eq(personPasskeys.tenantId, tenantId), isNull(personPasskeys.removedAt)))
      .orderBy(asc(personPasskeys.createdAt));
    const now = this.deps.clock();
    const links = await this.deps.db
      .select({ personId: personTokens.personId, expiresAt: personTokens.expiresAt })
      .from(personTokens)
      .where(
        and(
          eq(personTokens.tenantId, tenantId),
          eq(personTokens.kind, 'link'),
          isNull(personTokens.usedAt),
        ),
      );
    return rows.map((p) => ({
      id: p.id,
      email: p.email,
      name: p.name,
      role: p.role,
      createdAt: iso(p.createdAt),
      createdBy: p.createdBy,
      passkeys: keys
        .filter((k) => k.personId === p.id)
        .map((k) => ({
          id: k.id,
          label: k.label,
          createdAt: iso(k.createdAt),
          lastUsedAt: k.lastUsedAt ? iso(k.lastUsedAt) : null,
        })),
      hasPassword: p.passwordHash !== null,
      linkWaiting: links.some((l) => l.personId === p.id && l.expiresAt > now),
    }));
  }

  // Adds a person and makes their first link.
  async add(
    tenantId: string,
    input: AddPerson,
    actor: string,
  ): Promise<{ person: PersonView; link: MadeLink }> {
    this.site();
    const now = this.deps.clock();
    const person = await this.deps.db.transaction(async (tx) => {
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(people)
        .where(and(eq(people.tenantId, tenantId), isNull(people.removedAt)));
      if ((count?.n ?? 0) >= MAX_PEOPLE) {
        throw new ConflictError(`An organisation can have at most ${MAX_PEOPLE} people`);
      }
      const [exists] = await tx
        .select({ id: people.id })
        .from(people)
        .where(
          and(
            eq(people.tenantId, tenantId),
            sql`lower(${people.email}) = ${input.email}`,
            isNull(people.removedAt),
          ),
        );
      if (exists) throw new ConflictError('A person with this address is already here');
      const [row] = await tx
        .insert(people)
        .values({
          tenantId,
          email: input.email,
          name: input.name,
          role: input.role,
          createdAt: now,
          createdBy: actor,
        })
        .returning();
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'person.added',
        decisionId: null,
        payload: {
          person_id: row!.id,
          email: row!.email,
          name: row!.name,
          role: row!.role,
          actor,
        },
      });
      return row!;
    });
    const link = await this.makeLink(tenantId, person, actor);
    return {
      person: {
        id: person.id,
        email: person.email,
        name: person.name,
        role: person.role,
        createdAt: iso(person.createdAt),
        createdBy: person.createdBy,
        passkeys: [],
        hasPassword: false,
        linkWaiting: true,
      },
      link,
    };
  }

  // A new link for a person: a new device, or a lost one. Any link they
  // had before stops working.
  async newLink(tenantId: string, personId: string, actor: string): Promise<MadeLink> {
    this.site();
    const person = await this.person(tenantId, personId);
    return this.makeLink(tenantId, person, actor);
  }

  private async person(tenantId: string, personId: string) {
    const [row] = await this.deps.db
      .select()
      .from(people)
      .where(
        and(
          eq(people.tenantId, tenantId),
          eq(people.id, personId),
          isNull(people.removedAt),
        ),
      );
    if (!row) throw new NotFoundError('person');
    return row;
  }

  private async makeLink(
    tenantId: string,
    person: { id: string; email: string; name: string },
    actor: string,
    // Why the link is made: a person was added, or forgot their password.
    why: 'invited' | 'reset' = 'invited',
  ): Promise<MadeLink> {
    const site = this.site();
    const now = this.deps.clock();
    const made = `rbj_${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(now.getTime() + PERSON_LINK_HOURS * 3600 * 1000);
    const organisation = await this.deps.db.transaction(async (tx) => {
      // What ran out over a day ago is cleared away, used challenges too.
      await tx
        .delete(personTokens)
        .where(
          and(
            eq(personTokens.tenantId, tenantId),
            lt(personTokens.expiresAt, new Date(now.getTime() - 24 * 3600 * 1000)),
          ),
        );
      // One live link for a person at a time.
      await tx
        .update(personTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(personTokens.tenantId, tenantId),
            eq(personTokens.kind, 'link'),
            eq(personTokens.personId, person.id),
            isNull(personTokens.usedAt),
          ),
        );
      await tx.insert(personTokens).values({
        tokenHash: sha256(made),
        tenantId,
        kind: 'link',
        personId: person.id,
        createdAt: now,
        expiresAt,
      });
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'person.link_made',
        decisionId: null,
        payload: { person_id: person.id, email: person.email, actor, why },
      });
      const [tenant] = await tx
        .select({ name: tenants.name })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      return tenant?.name ?? '';
    });
    const url = `${site.origin}/join/${made}`;
    const emailed = await this.email(tenantId, why, {
      to: person.email,
      name: person.name,
      organisation,
      invited_by: actor,
      url,
      expires_at: expiresAt.toISOString(),
    });
    return { emailed, url: emailed ? null : url, expiresAt: expiresAt.toISOString() };
  }

  // Hands a link to the operator's receiver to be emailed. False when there
  // is none, the cap is reached or it did not take it: the caller then shows
  // the link to the admin, so a person is never left without one.
  private async email(
    tenantId: string,
    why: 'invited' | 'reset',
    body: Record<string, string>,
  ): Promise<boolean> {
    const receiver = this.deps.receiver;
    if (!receiver) return false;
    const within = await this.deps.limiter.hit(
      `person-link-mail:${tenantId}`,
      LINK_EMAILS_AN_HOUR,
      3600,
    );
    if (!within) return false;
    try {
      const res = await receiver.fetch(receiver.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${receiver.secret}`,
        },
        body: JSON.stringify({
          type: why === 'reset' ? 'person.password_reset' : 'person.invited',
          tenant_id: tenantId,
          ...body,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async setRole(
    tenantId: string,
    personId: string,
    newRole: PersonRole,
    actor: string,
  ): Promise<void> {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [tenant] = await tx
        .select({ peopleOnly: tenants.peopleOnly })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        // The same lock the evidence log takes (see EventLog.append), so two
        // changes to the people of one organisation run one after the other.
        .for('no key update');
      const [row] = await tx
        .select()
        .from(people)
        .where(
          and(
            eq(people.tenantId, tenantId),
            eq(people.id, personId),
            isNull(people.removedAt),
          ),
        );
      if (!row) throw new NotFoundError('person');
      if (row.role === newRole) return;
      if (tenant?.peopleOnly && row.role === 'admin') {
        await this.assertAnotherAdmin(tx, tenantId, personId);
      }
      await tx
        .update(people)
        .set({ role: newRole })
        .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
      // A session holds the role it was opened with, so the person signs in
      // again to get the new one.
      await this.endSessions(tx, tenantId, personId, now);
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'person.role_changed',
        decisionId: null,
        payload: {
          person_id: personId,
          email: row.email,
          from: row.role,
          to: newRole,
          actor,
        },
      });
    });
  }

  // Removes a person. Their passkeys stop working and every browser they
  // are signed in on is signed out, in the same transaction.
  async remove(tenantId: string, personId: string, actor: string): Promise<void> {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [tenant] = await tx
        .select({ peopleOnly: tenants.peopleOnly })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .for('no key update');
      const [row] = await tx
        .select()
        .from(people)
        .where(
          and(
            eq(people.tenantId, tenantId),
            eq(people.id, personId),
            isNull(people.removedAt),
          ),
        );
      if (!row) throw new NotFoundError('person');
      if (tenant?.peopleOnly && row.role === 'admin') {
        await this.assertAnotherAdmin(tx, tenantId, personId);
      }
      await tx
        .update(people)
        .set({ removedAt: now })
        .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
      await tx
        .update(personPasskeys)
        .set({ removedAt: now })
        .where(
          and(
            eq(personPasskeys.tenantId, tenantId),
            eq(personPasskeys.personId, personId),
            isNull(personPasskeys.removedAt),
          ),
        );
      await tx
        .update(personTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(personTokens.tenantId, tenantId),
            eq(personTokens.personId, personId),
            isNull(personTokens.usedAt),
          ),
        );
      await this.endSessions(tx, tenantId, personId, now);
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'person.removed',
        decisionId: null,
        payload: { person_id: personId, email: row.email, role: row.role, actor },
      });
    });
  }

  // Removes one passkey: an admin anyone's, a person their own. Sessions
  // opened with any of the person's passkeys end, because a session does not
  // say which passkey opened it.
  async removePasskey(
    tenantId: string,
    passkeyId: string,
    actor: string,
    onlyOf?: string,
  ): Promise<void> {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [tenant] = await tx
        .select({ peopleOnly: tenants.peopleOnly })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .for('no key update');
      const [row] = await tx
        .select()
        .from(personPasskeys)
        .where(
          and(
            eq(personPasskeys.tenantId, tenantId),
            eq(personPasskeys.id, passkeyId),
            isNull(personPasskeys.removedAt),
          ),
        );
      if (!row || (onlyOf && row.personId !== onlyOf)) throw new NotFoundError('passkey');
      if (tenant?.peopleOnly) {
        // The last passkey of the last admin who can sign in stays.
        const [left] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(personPasskeys)
          .where(
            and(
              eq(personPasskeys.tenantId, tenantId),
              eq(personPasskeys.personId, row.personId),
              isNull(personPasskeys.removedAt),
            ),
          );
        const [owner] = await tx
          .select({ role: people.role })
          .from(people)
          .where(and(eq(people.tenantId, tenantId), eq(people.id, row.personId)));
        if (owner?.role === 'admin' && (left?.n ?? 0) <= 1) {
          await this.assertAnotherAdmin(tx, tenantId, row.personId);
        }
      }
      await tx
        .update(personPasskeys)
        .set({ removedAt: now })
        .where(
          and(eq(personPasskeys.tenantId, tenantId), eq(personPasskeys.id, passkeyId)),
        );
      await this.endSessions(tx, tenantId, row.personId, now);
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'person.passkey_removed',
        decisionId: null,
        payload: {
          person_id: row.personId,
          passkey_id: passkeyId,
          label: row.label,
          actor,
        },
      });
    });
  }

  // Refuses when no other admin could sign in afterwards.
  private async assertAnotherAdmin(
    tx: Db,
    tenantId: string,
    exceptPersonId: string,
  ): Promise<void> {
    if ((await this.adminsWhoCanSignIn(tx, tenantId, exceptPersonId)) === 0) {
      throw new LastAdminError();
    }
  }

  // Admins who hold at least one passkey, or a password.
  private async adminsWhoCanSignIn(
    db: Db,
    tenantId: string,
    exceptPersonId?: string,
  ): Promise<number> {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(people)
      .where(
        and(
          eq(people.tenantId, tenantId),
          eq(people.role, 'admin'),
          isNull(people.removedAt),
          exceptPersonId ? sql`${people.id} <> ${exceptPersonId}` : undefined,
          sql`(${people.passwordHash} is not null or exists (select 1 from ${personPasskeys} where ${personPasskeys.personId} = ${people.id} and ${personPasskeys.removedAt} is null))`,
        ),
      );
    return row?.n ?? 0;
  }

  private async endSessions(
    tx: Db,
    tenantId: string,
    personId: string,
    now: Date,
  ): Promise<void> {
    await tx
      .update(personSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(personSessions.tenantId, tenantId),
          eq(personSessions.personId, personId),
          isNull(personSessions.revokedAt),
        ),
      );
  }

  // ---- The "people only" rule.

  async rule(tenantId: string): Promise<{
    available: boolean;
    on: boolean;
    people: number;
    adminsWhoCanSignIn: number;
  }> {
    const [tenant] = await this.deps.db
      .select({ peopleOnly: tenants.peopleOnly })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new NotFoundError('tenant');
    const [count] = await this.deps.db
      .select({ n: sql<number>`count(*)::int` })
      .from(people)
      .where(and(eq(people.tenantId, tenantId), isNull(people.removedAt)));
    return {
      available: this.available,
      on: tenant.peopleOnly,
      people: count?.n ?? 0,
      adminsWhoCanSignIn: await this.adminsWhoCanSignIn(this.deps.db, tenantId),
    };
  }

  // Whether a tenant turned admin-key sign-in off for people. Asked on
  // every dashboard call made with a key, so it reads one column.
  async required(tenantId: string): Promise<boolean> {
    const [tenant] = await this.deps.db
      .select({ peopleOnly: tenants.peopleOnly })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return tenant?.peopleOnly ?? false;
  }

  // Turns the rule on or off. Only a person who is signed in as themselves
  // may: turning it on by a key could lock everyone out, and turning it off
  // by a key would let a leaked key undo the rule that holds it back.
  async setRule(principal: Principal, on: boolean, actor: string) {
    const tenantId = principal.tenantId;
    if (!principal.person) {
      throw new ForbiddenError(
        'not_a_person',
        'Sign in as a person to change this. It decides whether admin keys can sign in to the dashboard, so a key cannot change it',
      );
    }
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [tenant] = await tx
        .select({ peopleOnly: tenants.peopleOnly })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .for('no key update');
      if (!tenant) throw new NotFoundError('tenant');
      if (tenant.peopleOnly === on) return;
      await tx.update(tenants).set({ peopleOnly: on }).where(eq(tenants.id, tenantId));
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'tenant.people_only_changed',
        decisionId: null,
        payload: { on, actor },
      });
    });
    return this.rule(tenantId);
  }

  // ---- Signing in. No key: these run before anyone is known.

  // Step one: a challenge for the passkey to sign. It names no passkey, so
  // the browser offers whichever the person has for this dashboard, and a
  // stranger learns nothing about who can sign in.
  async signInOptions() {
    const site = this.site();
    return generateAuthenticationOptions({
      rpID: site.id,
      userVerification: 'required',
      challenge: await this.newChallenge('sign_in', ''),
    });
  }

  // Step two: check the answer and open a session. The answer must be
  // signed by a passkey of a person who is still here, for this dashboard,
  // over a challenge handed out in the last few minutes, with the person
  // checked by their device. A challenge works once.
  async signIn(input: SignInBody): Promise<OpenedSession> {
    const site = this.site();
    const failed = () =>
      new UnauthenticatedError('That passkey could not be checked. Try again');
    const [found] = rowsOf<{
      id: string;
      tenant_id: string;
      person_id: string;
      public_key: string;
      counter: string | number;
      transports: string | null;
      email: string;
      name: string;
      role: PersonRole;
    }>(
      await this.deps.db.execute(
        sql`select * from riskbound_find_person_passkey(${input.response.id})`,
      ),
    );
    if (!found) {
      throw new UnauthenticatedError(
        'This passkey is not set up here. Ask an admin of your organisation for a link to add one',
      );
    }
    if (
      await runWithTenant(found.tenant_id, () => this.deps.ssoRequired(found.tenant_id))
    ) {
      throw new SsoRequiredError(
        'This organisation signs in with SSO. A passkey does not sign in here',
      );
    }

    let once = '';
    let expiresAt: Date | null = null;
    let counter: number;
    try {
      const checked = await verifyAuthenticationResponse({
        response: input.response as unknown as AuthenticationResponseJSON,
        expectedChallenge: async (challenge) => {
          const ours = await this.readChallenge(challenge, 'sign_in', '');
          if (!ours) return false;
          once = challenge;
          expiresAt = ours.expiresAt;
          return true;
        },
        expectedOrigin: site.origin,
        expectedRPID: site.id,
        credential: {
          id: input.response.id,
          publicKey: new Uint8Array(Buffer.from(found.public_key, 'base64url')),
          counter: Number(found.counter),
          transports: found.transports
            ? (JSON.parse(found.transports) as never)
            : undefined,
        },
        requireUserVerification: true,
      });
      if (!checked.verified || !once || !expiresAt) throw failed();
      counter = checked.authenticationInfo.newCounter;
    } catch {
      throw failed();
    }

    const tenantId = found.tenant_id;
    const now = this.deps.clock();
    return runWithTenant(tenantId, () =>
      this.deps.db.transaction(async (tx) => {
        await this.useOnce(tx, tenantId, once, expiresAt!, now);
        await tx
          .update(personPasskeys)
          .set({ counter, lastUsedAt: now })
          .where(
            and(eq(personPasskeys.tenantId, tenantId), eq(personPasskeys.id, found.id)),
          );
        return this.openSession(
          tx,
          tenantId,
          {
            id: found.person_id,
            email: found.email,
            name: found.name,
            role: found.role,
          },
          found.id,
          now,
        );
      }),
    );
  }

  // Records a challenge as used. A second use finds the row and is refused.
  private async useOnce(
    tx: Db,
    tenantId: string,
    challenge: string,
    expiresAt: Date,
    now: Date,
  ): Promise<void> {
    const saved = await tx
      .insert(personTokens)
      .values({
        tokenHash: sha256(`once:${challenge}`),
        tenantId,
        kind: 'once',
        createdAt: now,
        expiresAt,
        usedAt: now,
      })
      .onConflictDoNothing()
      .returning({ hash: personTokens.tokenHash });
    if (saved.length !== 1) {
      throw new UnauthenticatedError('That request was already used. Try again');
    }
  }

  private async openSession(
    tx: Db,
    tenantId: string,
    person: { id: string; email: string; name: string; role: PersonRole },
    // The passkey that opened it, or null when a password did.
    passkeyId: string | null,
    now: Date,
  ): Promise<OpenedSession> {
    const made = `rb_person_${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(now.getTime() + PERSON_SESSION_HOURS * 3600 * 1000);
    const [row] = await tx
      .insert(personSessions)
      .values({
        tenantId,
        tokenHash: sha256(made),
        personId: person.id,
        passkeyId,
        role: person.role,
        createdAt: now,
        expiresAt,
      })
      .returning({ id: personSessions.id });
    await this.deps.eventLog.append(tx, now, {
      tenantId,
      type: 'person.signed_in',
      decisionId: null,
      payload: {
        session_id: row!.id,
        person_id: person.id,
        passkey_id: passkeyId,
        method: passkeyId ? 'passkey' : 'password',
        email: person.email,
        name: person.name,
        role: person.role,
      },
    });
    return {
      token: made,
      expiresAt: expiresAt.toISOString(),
      tenantId,
      person: {
        sessionId: row!.id,
        issuer: LOCAL_ISSUER,
        subject: person.id,
        email: person.email,
        name: person.name,
        role: person.role,
      },
    };
  }

  // The live session behind a token, with its tenant. Runs before the
  // tenant is known, so it goes through a function (migration 0037).
  async findSession(value: string): Promise<{ tenantId: string; person: Person } | null> {
    if (!value.startsWith('rb_person_')) return null;
    const [row] = rowsOf<{
      id: string;
      tenant_id: string;
      person_id: string;
      email: string;
      name: string;
      role: string;
    }>(
      await this.deps.db.execute(
        sql`select * from riskbound_find_person_session(${sha256(value)}, ${this.deps.clock().toISOString()}::timestamptz)`,
      ),
    );
    if (!row) return null;
    const known = (PERSON_ROLES as readonly string[]).includes(row.role);
    return {
      tenantId: row.tenant_id,
      person: {
        sessionId: row.id,
        issuer: LOCAL_ISSUER,
        subject: row.person_id,
        email: row.email,
        name: row.name,
        // A role this server does not know gets the least.
        role: known ? (row.role as PersonRole) : 'viewer',
      },
    };
  }

  async signOut(tenantId: string, sessionId: string): Promise<void> {
    await this.deps.db
      .update(personSessions)
      .set({ revokedAt: this.deps.clock() })
      .where(
        and(
          eq(personSessions.tenantId, tenantId),
          eq(personSessions.id, sessionId),
          isNull(personSessions.revokedAt),
        ),
      );
  }

  // ---- Passwords (docs/adr/0046). A person may hold a password beside a
  // passkey, or in place of one.

  // Refuses a password that is the person's own address.
  passwordAllowed(password: string, personEmail: string): void {
    if (password.trim().toLowerCase() === personEmail.toLowerCase()) {
      throw new InvalidInputError('The password must not be your email address');
    }
  }

  private async checkNewPassword(password: string, personEmail: string): Promise<string> {
    this.passwordAllowed(password, personEmail);
    return hashPassword(password);
  }

  // Signs a person in with their address and password. Every refusal reads
  // the same, so a stranger learns nothing about which addresses are here.
  async signInWithPassword(input: PasswordSignIn): Promise<OpenedSession> {
    const refused = () =>
      new UnauthenticatedError('The email address or the password is wrong');
    const within = await this.deps.limiter.hit(
      `person-password:${sha256(input.email)}`,
      PASSWORD_TRIES_A_QUARTER,
      900,
    );
    if (!within) throw new TooManyTriesError();

    const found = rowsOf<{
      id: string;
      tenant_id: string;
      email: string;
      name: string;
      role: PersonRole;
      password_hash: string | null;
      failed_sign_ins: number;
      locked_until: string | Date | null;
    }>(
      await this.deps.db.execute(
        sql`select * from riskbound_find_people_by_email(${input.email})`,
      ),
    );
    const now = this.deps.clock();
    let checked = false;
    for (const row of found) {
      if (!row.password_hash) continue;
      // Held after too many wrong tries: not checked at all until it ends.
      if (row.locked_until && new Date(row.locked_until).getTime() > now.getTime()) {
        continue;
      }
      checked = true;
      const tenantId = row.tenant_id;
      if (!(await verifyPassword(input.password, row.password_hash))) {
        await this.wrongPassword(tenantId, row.id, row.email, now);
        continue;
      }
      if (await runWithTenant(tenantId, () => this.deps.ssoRequired(tenantId))) {
        throw new SsoRequiredError(
          'This organisation signs in with SSO. A password does not sign in here',
        );
      }
      return runWithTenant(tenantId, () =>
        this.deps.db.transaction(async (tx) => {
          await tx
            .update(people)
            .set({ failedSignIns: 0, lockedUntil: null })
            .where(and(eq(people.tenantId, tenantId), eq(people.id, row.id)));
          return this.openSession(tx, tenantId, row, null, now);
        }),
      );
    }
    if (!checked) await spendTime(input.password);
    throw refused();
  }

  // Counts a wrong password, and holds sign-in by password for the person
  // once there have been too many in a row.
  private async wrongPassword(
    tenantId: string,
    personId: string,
    personEmail: string,
    now: Date,
  ): Promise<void> {
    const until = new Date(now.getTime() + PASSWORD_HOLD_MINUTES * 60 * 1000);
    await runWithTenant(tenantId, () =>
      this.deps.db.transaction(async (tx) => {
        const [after] = await tx
          .update(people)
          .set({
            failedSignIns: sql`${people.failedSignIns} + 1`,
            lockedUntil: sql`case when ${people.failedSignIns} + 1 >= ${PASSWORD_TRIES} then ${until.toISOString()}::timestamptz else ${people.lockedUntil} end`,
          })
          .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)))
          .returning({ failed: people.failedSignIns });
        if (after && after.failed === PASSWORD_TRIES) {
          await this.deps.eventLog.append(tx, now, {
            tenantId,
            type: 'person.sign_in_held',
            decisionId: null,
            payload: {
              person_id: personId,
              email: personEmail,
              tries: PASSWORD_TRIES,
              until: until.toISOString(),
            },
          });
        }
      }),
    );
  }

  // Writes a new password for a person and says so in the record. Their
  // other sessions end, so a stolen one does not outlive the change.
  private async storePassword(
    tx: Db,
    tenantId: string,
    person: { id: string; email: string },
    hash: string,
    how: 'link' | 'signed_in' | 'first',
    now: Date,
    keepSessionId?: string,
  ): Promise<void> {
    await tx
      .update(people)
      .set({
        passwordHash: hash,
        passwordSetAt: now,
        failedSignIns: 0,
        lockedUntil: null,
      })
      .where(and(eq(people.tenantId, tenantId), eq(people.id, person.id)));
    await tx
      .update(personSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(personSessions.tenantId, tenantId),
          eq(personSessions.personId, person.id),
          isNull(personSessions.revokedAt),
          keepSessionId ? sql`${personSessions.id} <> ${keepSessionId}` : undefined,
        ),
      );
    await this.deps.eventLog.append(tx, now, {
      tenantId,
      type: 'person.password_set',
      decisionId: null,
      payload: { person_id: person.id, email: person.email, how },
    });
  }

  // Uses a link to set a password: a first one, or a new one after it was
  // forgotten. The person is signed in.
  async setPasswordWithLink(input: LinkPassword): Promise<OpenedSession> {
    const row = await this.link(input.link_token);
    const hash = await this.checkNewPassword(input.password, row.email);
    const linkHash = sha256(input.link_token);
    const tenantId = row.tenant_id;
    const now = this.deps.clock();
    return runWithTenant(tenantId, () =>
      this.deps.db.transaction(async (tx) => {
        const used = await tx
          .update(personTokens)
          .set({ usedAt: now })
          .where(
            and(
              eq(personTokens.tenantId, tenantId),
              eq(personTokens.tokenHash, linkHash),
              eq(personTokens.kind, 'link'),
              isNull(personTokens.usedAt),
            ),
          )
          .returning({ personId: personTokens.personId });
        if (used.length !== 1) {
          throw new LinkGoneError('This link has already been used');
        }
        const [person] = await tx
          .select()
          .from(people)
          .where(
            and(
              eq(people.tenantId, tenantId),
              eq(people.id, row.person_id),
              isNull(people.removedAt),
            ),
          );
        if (!person) throw new LinkGoneError('This link no longer works');
        await this.storePassword(tx, tenantId, person, hash, 'link', now);
        return this.openSession(tx, tenantId, person, null, now);
      }),
    );
  }

  // A signed-in person sets or changes their own password. One who already
  // has a password must give it. Their other browsers are signed out.
  async setMyPassword(
    tenantId: string,
    person: Person,
    input: MyPassword,
  ): Promise<void> {
    const row = await this.person(tenantId, person.subject);
    if (row.passwordHash) {
      // A missing current password is checked like a wrong one: an empty
      // string matches no hash.
      const right = await verifyPassword(input.current_password ?? '', row.passwordHash);
      if (!right) {
        throw new ForbiddenError('wrong_password', 'The current password is wrong');
      }
    }
    const hash = await this.checkNewPassword(input.new_password, row.email);
    const now = this.deps.clock();
    await this.deps.db.transaction((tx) =>
      this.storePassword(tx, tenantId, row, hash, 'signed_in', now, person.sessionId),
    );
  }

  // Someone says they forgot their password. Where this server can email,
  // each person with that address is sent a new link; anyone else is told
  // nothing. It always answers the same, and it never says whether the
  // address is known.
  async forgot(input: Forgot): Promise<void> {
    if (!this.rp || !this.deps.receiver) return;
    const within = await this.deps.limiter.hit(
      `person-forgot:${sha256(input.email)}`,
      FORGOT_AN_HOUR,
      3600,
    );
    if (!within) return;
    const found = rowsOf<{ id: string; tenant_id: string; email: string; name: string }>(
      await this.deps.db.execute(
        sql`select * from riskbound_find_people_by_email(${input.email})`,
      ),
    );
    for (const row of found) {
      const tenantId = row.tenant_id;
      try {
        await runWithTenant(tenantId, async () => {
          if (await this.deps.ssoRequired(tenantId)) return;
          await this.makeLink(tenantId, row, 'the person, by "forgot password"', 'reset');
        });
      } catch (err) {
        // One organisation's failure must not show in the answer. It is
        // logged, with no address, so it can be found.
        console.warn(
          `password reset link not made for an organisation (${tenantId})`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  // The first person of a new organisation: its admin, with a password, so
  // nobody has to sign in with the admin key. Called once, when the
  // organisation is made.
  async addFirst(
    tenantId: string,
    personEmail: string,
    input: FirstPerson,
  ): Promise<OpenedSession> {
    const hash = await this.checkNewPassword(input.password, personEmail);
    const now = this.deps.clock();
    return runWithTenant(tenantId, () =>
      this.deps.db.transaction(async (tx) => {
        const [count] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(people)
          .where(eq(people.tenantId, tenantId));
        if ((count?.n ?? 0) > 0)
          throw new ConflictError('This organisation has people already');
        const [row] = await tx
          .insert(people)
          .values({
            tenantId,
            email: personEmail.toLowerCase(),
            name: input.name,
            role: 'admin',
            createdAt: now,
            createdBy: 'the person who made the organisation',
          })
          .returning();
        await this.deps.eventLog.append(tx, now, {
          tenantId,
          type: 'person.added',
          decisionId: null,
          payload: {
            person_id: row!.id,
            email: row!.email,
            name: row!.name,
            role: row!.role,
            actor: 'the person who made the organisation',
          },
        });
        await this.storePassword(tx, tenantId, row!, hash, 'first', now);
        return this.openSession(tx, tenantId, row!, null, now);
      }),
    );
  }

  // ---- Adding a passkey: with a link, or signed in.

  private async link(value: string) {
    const [row] = rowsOf<{
      tenant_id: string;
      person_id: string;
      email: string;
      name: string;
      organisation: string;
      expires_at: string | Date;
      used_at: string | Date | null;
    }>(
      await this.deps.db.execute(
        sql`select * from riskbound_find_person_link(${sha256(value)})`,
      ),
    );
    if (!row) throw new NotFoundError('The link');
    if (row.used_at) throw new LinkGoneError('This link has already been used');
    if (new Date(row.expires_at).getTime() <= this.deps.clock().getTime()) {
      throw new LinkGoneError('This link has run out. Ask an admin for a new one');
    }
    return row;
  }

  // Who a link is for, while it can still be used.
  async lookLink(value: string) {
    this.site();
    const row = await this.link(value);
    return {
      email: row.email,
      name: row.name,
      organisation: row.organisation,
      expiresAt: iso(row.expires_at),
    };
  }

  private async registrationOptions(
    tenantId: string,
    person: { id: string; email: string; name: string },
    binding: string,
  ) {
    const site = this.site();
    const existing = await runWithTenant(tenantId, () =>
      this.deps.db
        .select({ credentialId: personPasskeys.credentialId })
        .from(personPasskeys)
        .where(
          and(
            eq(personPasskeys.tenantId, tenantId),
            eq(personPasskeys.personId, person.id),
            isNull(personPasskeys.removedAt),
          ),
        ),
    );
    if (existing.length >= MAX_PASSKEYS) {
      throw new ConflictError(`A person can have at most ${MAX_PASSKEYS} passkeys`);
    }
    return generateRegistrationOptions({
      rpName: 'Riskbound',
      rpID: site.id,
      userName: person.email,
      userDisplayName: person.name,
      // The person's own id, so a device keeps one passkey for a person in
      // an organisation and not a pile.
      userID: Uint8Array.from(Buffer.from(person.id.replace(/-/g, ''), 'hex')),
      challenge: await this.newChallenge('add', binding),
      // We do not ask who made the device. Any passkey the person's device
      // can check them with is good.
      attestationType: 'none',
      excludeCredentials: existing.map((k) => ({ id: k.credentialId })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
  }

  async addOptionsWithLink(linkToken: string) {
    const row = await this.link(linkToken);
    return this.registrationOptions(
      row.tenant_id,
      { id: row.person_id, email: row.email, name: row.name },
      `link:${sha256(linkToken)}`,
    );
  }

  async addOptionsSignedIn(tenantId: string, person: Person) {
    const row = await this.person(tenantId, person.subject);
    return this.registrationOptions(tenantId, row, `person:${row.id}`);
  }

  private async checkRegistration(input: AddPasskeyBody, binding: string) {
    const site = this.site();
    const failed = () =>
      new UnauthenticatedError('That passkey could not be added. Try again');
    let once = '';
    let expiresAt: Date | null = null;
    try {
      const checked = await verifyRegistrationResponse({
        response: input.response as unknown as RegistrationResponseJSON,
        expectedChallenge: async (challenge) => {
          const ours = await this.readChallenge(challenge, 'add', binding);
          if (!ours) return false;
          once = challenge;
          expiresAt = ours.expiresAt;
          return true;
        },
        expectedOrigin: site.origin,
        expectedRPID: site.id,
        requireUserVerification: true,
      });
      if (!checked.verified || !checked.registrationInfo || !once || !expiresAt) {
        throw failed();
      }
      return {
        once,
        expiresAt: expiresAt as Date,
        credential: checked.registrationInfo.credential,
      };
    } catch {
      throw failed();
    }
  }

  private async storePasskey(
    tx: Db,
    tenantId: string,
    personId: string,
    checked: Awaited<ReturnType<PeopleService['checkRegistration']>>,
    label: string | undefined,
    now: Date,
  ): Promise<string> {
    await this.useOnce(tx, tenantId, checked.once, checked.expiresAt, now);
    const saved = await tx
      .insert(personPasskeys)
      .values({
        tenantId,
        personId,
        credentialId: checked.credential.id,
        publicKey: Buffer.from(checked.credential.publicKey).toString('base64url'),
        counter: checked.credential.counter,
        transports: checked.credential.transports?.length
          ? JSON.stringify(checked.credential.transports.slice(0, 8))
          : null,
        label: label ?? null,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: personPasskeys.id });
    if (saved.length !== 1) {
      throw new ConflictError('That passkey is already set up. Sign in with it');
    }
    await this.deps.eventLog.append(tx, now, {
      tenantId,
      type: 'person.passkey_added',
      decisionId: null,
      payload: { person_id: personId, passkey_id: saved[0]!.id, label: label ?? null },
    });
    return saved[0]!.id;
  }

  // Adds the passkey a link's holder made, uses the link up and signs the
  // person in: they have just shown both the link and the passkey.
  async addWithLink(
    input: AddPasskeyBody & { link_token: string },
  ): Promise<OpenedSession> {
    const row = await this.link(input.link_token);
    const linkHash = sha256(input.link_token);
    const checked = await this.checkRegistration(input, `link:${linkHash}`);
    const tenantId = row.tenant_id;
    const now = this.deps.clock();
    return runWithTenant(tenantId, () =>
      this.deps.db.transaction(async (tx) => {
        const used = await tx
          .update(personTokens)
          .set({ usedAt: now })
          .where(
            and(
              eq(personTokens.tenantId, tenantId),
              eq(personTokens.tokenHash, linkHash),
              eq(personTokens.kind, 'link'),
              isNull(personTokens.usedAt),
            ),
          )
          .returning({ personId: personTokens.personId });
        if (used.length !== 1) {
          throw new LinkGoneError('This link has already been used');
        }
        const [person] = await tx
          .select()
          .from(people)
          .where(
            and(
              eq(people.tenantId, tenantId),
              eq(people.id, row.person_id),
              isNull(people.removedAt),
            ),
          );
        if (!person) throw new LinkGoneError('This link no longer works');
        const passkeyId = await this.storePasskey(
          tx,
          tenantId,
          person.id,
          checked,
          input.label,
          now,
        );
        return this.openSession(tx, tenantId, person, passkeyId, now);
      }),
    );
  }

  // Adds another passkey for the signed-in person: a second device.
  async addSignedIn(
    tenantId: string,
    person: Person,
    input: AddPasskeyBody,
  ): Promise<{ id: string }> {
    const row = await this.person(tenantId, person.subject);
    const checked = await this.checkRegistration(input, `person:${row.id}`);
    const now = this.deps.clock();
    return this.deps.db.transaction(async (tx) => ({
      id: await this.storePasskey(tx, tenantId, row.id, checked, input.label, now),
    }));
  }

  // The signed-in person's own passkeys.
  async mine(tenantId: string, person: Person) {
    if (person.issuer !== LOCAL_ISSUER) return null;
    const all = await this.list(tenantId);
    return all.find((p) => p.id === person.subject) ?? null;
  }
}
