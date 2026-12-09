import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import {
  ConflictError,
  DomainError,
  InvalidInputError,
  NotFoundError,
  UnauthenticatedError,
} from '../../common/errors';
import { rowsOf } from '../../db/rows';
import type { Db } from '../../db/types';
import type { RateLimiter } from '../limits/rate-limiter';

export const OPERATOR_SIGNIN = Symbol('OPERATOR_SIGNIN');

// A link to add a passkey is good for this long, once.
export const PASSKEY_LINK_TTL_MINUTES = 30;
// For links asked for from the console's public sign-in page: at most this
// many for one address in a quarter of an hour, and this many in a day. The
// page emails each one, so without a limit a stranger could fill an inbox.
export const PASSKEY_LINKS_PER_QUARTER_HOUR = 3;
export const PASSKEY_LINKS_PER_DAY = 10;
const QUARTER_HOUR_SECONDS = 15 * 60;
const DAY_SECONDS = 24 * 60 * 60;
// A signed-in browser stays signed in for this long.
export const OPERATOR_SESSION_HOURS = 8;
// A challenge lives for minutes. One that claims to live longer than this is
// refused, so the table of used challenges cannot be made to keep them.
const ONCE_MAX_MS = 60 * 60 * 1000;

const base64url = (max: number) =>
  z
    .string()
    .min(16)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/, 'must be base64url');

const email = z.string().trim().toLowerCase().email().max(254);
const token = z.string().min(20).max(200);
// A challenge that may be used one time, and when it runs out.
const once = {
  once: z.string().min(16).max(600),
  once_expires_at: z.string().datetime(),
};

export const createLinkSchema = z.object({
  email,
  // True when a visitor asked for the link on the sign-in page, which
  // applies the limits above. The operator's own request leaves it out:
  // whoever holds the operator key is not held back by them.
  from_form: z.boolean().optional(),
});
export type CreateLink = z.infer<typeof createLinkSchema>;

export const tokenSchema = z.object({ token });
export type TokenBody = z.infer<typeof tokenSchema>;

export const addPasskeySchema = z
  .object({
    ...once,
    // What lets the caller add a passkey: a link, or a session.
    link_token: token.optional(),
    session_token: token.optional(),
    credential_id: base64url(1400),
    public_key: base64url(2800),
    counter: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    transports: z.array(z.string().min(1).max(20)).max(8).optional(),
    label: z.string().trim().min(1).max(60).optional(),
  })
  .refine((v) => Boolean(v.link_token) !== Boolean(v.session_token), {
    message: 'give a link_token or a session_token, not both',
  });
export type AddPasskey = z.infer<typeof addPasskeySchema>;

export const findPasskeySchema = z.object({ credential_id: base64url(1400) });
export type FindPasskey = z.infer<typeof findPasskeySchema>;

export const signInSchema = z.object({
  ...once,
  passkey_id: z.string().uuid(),
  counter: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type SignIn = z.infer<typeof signInSchema>;

export class LinkGoneError extends DomainError {
  constructor(message: string) {
    super('link_gone', message, 410);
  }
}

export class TooManyLinksError extends DomainError {
  constructor() {
    super(
      'too_many_requests',
      'Too many links were asked for this address. Try again later.',
      429,
    );
  }
}

export interface Passkey {
  id: string;
  email: string;
  label: string | null;
  // The passkey's own id. Not a secret: a browser hands it to any site that
  // asks, and the console uses it to tell a device it already holds one.
  credential_id: string;
  created_at: string;
  last_used_at: string | null;
}

export interface Session {
  token: string;
  expires_at: string;
  email: string;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const iso = (v: string | Date) => new Date(v).toISOString();

// Sign-in to the operator's console with passkeys (docs/adr/0036).
//
// This is a store, not a judge. The console (the operator's own website)
// runs the passkey ceremony and checks the signature. This service keeps
// what must outlive a request: the public half of each passkey, the links
// that let a person add one, the sessions, and which challenges have been
// used. What it does enforce, it enforces in one statement each: a link
// works once, a challenge works once, and a session ends when its passkey
// is removed.
//
// Every method here is reached only with the operator key, which the
// console holds on its server. It is off unless WAITLIST=on and
// RISKBOUND_OPERATOR_KEY is set, like the rest of the operator's routes.
export class OperatorSignInService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly limiter: RateLimiter,
    private readonly enabled: boolean,
  ) {}

  private ensureOn(): void {
    if (!this.enabled) throw new NotFoundError('The page');
  }

  // When a challenge runs out. Refuses one that already has, or that claims
  // to live for longer than a challenge does.
  private onceExpiry(value: string): string {
    const at = new Date(value).getTime();
    const now = this.clock().getTime();
    if (at <= now) throw new UnauthenticatedError('That took too long. Try again.');
    if (at - now > ONCE_MAX_MS)
      throw new InvalidInputError('once_expires_at is too far away');
    return new Date(at).toISOString();
  }

  // Makes a link that lets its holder add a passkey for this address, and
  // returns its token, once. Only the token's hash is kept.
  async createLink(input: CreateLink): Promise<{ token: string; expires_at: string }> {
    this.ensureOn();
    if (input.from_form) {
      const key = `operator:passkey-link:${sha256(input.email)}`;
      // Both are counted on every request, so the day's count is true even
      // when the quarter hour refuses.
      const [quarter, day] = await Promise.all([
        this.limiter.hit(
          `${key}:quarter`,
          PASSKEY_LINKS_PER_QUARTER_HOUR,
          QUARTER_HOUR_SECONDS,
        ),
        this.limiter.hit(`${key}:day`, PASSKEY_LINKS_PER_DAY, DAY_SECONDS),
      ]);
      if (!quarter || !day) throw new TooManyLinksError();
    }
    const made = `rbp_${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(
      this.clock().getTime() + PASSKEY_LINK_TTL_MINUTES * 60 * 1000,
    ).toISOString();
    await this.db.execute(
      sql`select riskbound_operator_link_create(${sha256(made)}, ${input.email}, ${expiresAt}::timestamptz)`,
    );
    return { token: made, expires_at: expiresAt };
  }

  // Who a link is for, while it can still be used.
  async lookLink(value: string): Promise<{ email: string; expires_at: string }> {
    this.ensureOn();
    const [row] = rowsOf<{
      email: string;
      expires_at: string | Date;
      used_at: string | Date | null;
    }>(
      await this.db.execute(
        sql`select * from riskbound_operator_link_state(${sha256(value)})`,
      ),
    );
    if (!row) throw new NotFoundError('The link');
    if (row.used_at) throw new LinkGoneError('This link has already been used.');
    if (new Date(row.expires_at).getTime() <= this.clock().getTime()) {
      throw new LinkGoneError('This link has run out. Ask for a new one.');
    }
    return { email: row.email, expires_at: iso(row.expires_at) };
  }

  // Adds a passkey the console has already checked. With a link, the link
  // is used up and a session starts, because the person has just proved
  // they hold both the link and the passkey. With a session, the passkey is
  // for the signed-in person.
  async addPasskey(
    input: AddPasskey,
  ): Promise<{ passkey: { id: string; email: string }; session: Session | null }> {
    this.ensureOn();
    const onceExpiresAt = this.onceExpiry(input.once_expires_at);
    const signedIn = input.session_token ? await this.session(input.session_token) : null;
    const [row] = rowsOf<{ status: string; id: string | null; email: string | null }>(
      await this.db.execute(
        sql`select * from riskbound_operator_passkey_add(
          ${signedIn?.email ?? null}, ${input.credential_id}, ${input.public_key},
          ${input.counter}::bigint, ${input.transports ? JSON.stringify(input.transports) : null},
          ${input.label ?? null}, ${sha256(input.once)}, ${onceExpiresAt}::timestamptz,
          ${input.link_token ? sha256(input.link_token) : null})`,
      ),
    );
    if (row?.status === 'once_used') {
      throw new UnauthenticatedError('That request was already used. Try again.');
    }
    if (row?.status === 'exists') {
      throw new ConflictError('That passkey is already on the list.');
    }
    if (row?.status === 'link_gone') {
      throw new LinkGoneError(
        'This link has run out or was already used. Ask for a new one.',
      );
    }
    if (row?.status !== 'ok' || !row.id || !row.email) {
      throw new Error('the passkey could not be stored');
    }
    const passkey = { id: row.id, email: row.email };
    if (!input.link_token) return { passkey, session: null };
    return { passkey, session: await this.startSession(row.id, null, null) };
  }

  async passkeys(): Promise<Passkey[]> {
    this.ensureOn();
    const rows = rowsOf<{
      id: string;
      email: string;
      label: string | null;
      credential_id: string;
      created_at: string | Date;
      last_used_at: string | Date | null;
    }>(await this.db.execute(sql`select * from riskbound_operator_passkeys()`));
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      label: r.label,
      credential_id: r.credential_id,
      created_at: iso(r.created_at),
      last_used_at: r.last_used_at ? iso(r.last_used_at) : null,
    }));
  }

  // One passkey by the id the browser names at sign-in, with its public key.
  async findPasskey(input: FindPasskey): Promise<{
    id: string;
    email: string;
    public_key: string;
    counter: number;
    transports: string[];
  }> {
    this.ensureOn();
    const [row] = rowsOf<{
      id: string;
      email: string;
      public_key: string;
      counter: string | number;
      transports: string | null;
    }>(
      await this.db.execute(
        sql`select * from riskbound_operator_passkey_find(${input.credential_id})`,
      ),
    );
    if (!row) throw new NotFoundError('The passkey');
    return {
      id: row.id,
      email: row.email,
      public_key: row.public_key,
      counter: Number(row.counter),
      transports: row.transports ? (JSON.parse(row.transports) as string[]) : [],
    };
  }

  // Removes a passkey. Every browser signed in with it is signed out.
  async removePasskey(id: string): Promise<void> {
    this.ensureOn();
    const [row] = rowsOf<{ ok: boolean }>(
      await this.db.execute(
        sql`select riskbound_operator_passkey_remove(${id}::uuid) as ok`,
      ),
    );
    if (!row?.ok) throw new NotFoundError('The passkey');
  }

  // Starts a session after the console has checked a sign-in. The challenge
  // is used up in the same statement, so one answer signs in one time.
  async signIn(input: SignIn): Promise<Session> {
    this.ensureOn();
    return this.startSession(input.passkey_id, input.counter, {
      hash: sha256(input.once),
      expiresAt: this.onceExpiry(input.once_expires_at),
    });
  }

  private async startSession(
    passkeyId: string,
    counter: number | null,
    once: { hash: string; expiresAt: string } | null,
  ): Promise<Session> {
    const made = `rbs_${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(
      this.clock().getTime() + OPERATOR_SESSION_HOURS * 60 * 60 * 1000,
    ).toISOString();
    const [row] = rowsOf<{ status: string; email: string | null }>(
      await this.db.execute(
        sql`select * from riskbound_operator_session_create(
          ${sha256(made)}, ${passkeyId}::uuid, ${counter}::bigint, ${expiresAt}::timestamptz,
          ${once?.hash ?? null}, ${once?.expiresAt ?? null}::timestamptz)`,
      ),
    );
    if (row?.status === 'once_used') {
      throw new UnauthenticatedError('That request was already used. Try again.');
    }
    if (row?.status !== 'ok' || !row.email) {
      throw new UnauthenticatedError('That passkey is not on the list.');
    }
    return { token: made, expires_at: expiresAt, email: row.email };
  }

  // Who a session is. Refused once it has run out, ended, or lost its passkey.
  async session(
    value: string,
  ): Promise<{ email: string; passkey_id: string; expires_at: string }> {
    this.ensureOn();
    const [row] = rowsOf<{
      email: string;
      passkey_id: string;
      expires_at: string | Date;
    }>(
      await this.db.execute(
        sql`select * from riskbound_operator_session_state(${sha256(value)})`,
      ),
    );
    // The database's clock and this one can differ in a test, so check both.
    if (!row || new Date(row.expires_at).getTime() <= this.clock().getTime()) {
      throw new UnauthenticatedError('Sign in again.');
    }
    return {
      email: row.email,
      passkey_id: row.passkey_id,
      expires_at: iso(row.expires_at),
    };
  }

  async endSession(value: string): Promise<void> {
    this.ensureOn();
    await this.db.execute(sql`select riskbound_operator_session_end(${sha256(value)})`);
  }
}
