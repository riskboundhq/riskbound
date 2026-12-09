import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { DomainError, NotFoundError } from '../../common/errors';
import type { Db } from '../../db/types';

export const WAITLIST = Symbol('WAITLIST');

export const joinWaitlistSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  company: z.string().trim().min(1).max(200),
  // Which page or button the signup came from. Free text, kept as given.
  source: z.string().trim().max(100).optional(),
  // What the website worked out about the sign-up, stored as given
  // (docs/adr/0022, addendum). All optional, and none is checked against
  // anything: the endpoint has no key, so these are a visitor's word.
  // The country the request came from, as two letters. Never the address.
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  // What the person said they want to do, as the form's own short code.
  intent: z.string().trim().max(60).optional(),
  // The site or page that sent them, and the first page they opened.
  referrer: z.string().trim().max(200).optional(),
  landing: z.string().trim().max(200).optional(),
  // A campaign tag from the link they followed.
  campaign: z.string().trim().max(200).optional(),
});
export type JoinWaitlist = z.infer<typeof joinWaitlistSchema>;

export class WaitlistBusyError extends DomainError {
  constructor() {
    super(
      'too_many_requests',
      'Too many signups right now. Try again in a few minutes.',
      429,
    );
  }
}

// At most this many signups an hour, for the whole server. The endpoint has
// no key, so this bounds what a script can write. In memory: production is
// one instance (docs/adr/0008).
export const WAITLIST_HOURLY_CAP = 300;
const HOUR_MS = 60 * 60 * 1000;

// The early-access waitlist of a hosted Riskbound (docs/adr/0022). Not
// tenant data: one table in its own schema that the API can add to and
// cannot read. Off unless WAITLIST=on, so a self-hosted install has no
// open endpoint.
export class WaitlistService {
  private recent: number[] = [];

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly enabled: boolean,
  ) {}

  async join(input: JoinWaitlist): Promise<void> {
    if (!this.enabled) throw new NotFoundError('The waitlist');
    const now = this.clock().getTime();
    this.recent = this.recent.filter((t) => now - t < HOUR_MS);
    if (this.recent.length >= WAITLIST_HOURLY_CAP) throw new WaitlistBusyError();
    this.recent.push(now);
    await this.db.execute(
      sql`select riskbound_join_waitlist(${input.email}, ${input.company}, ${input.source ?? null},
        ${input.country ?? null}, ${input.intent ?? null}, ${input.referrer ?? null},
        ${input.landing ?? null}, ${input.campaign ?? null})`,
    );
  }
}
