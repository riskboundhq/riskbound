import { sql } from 'drizzle-orm';
import { rowsOf } from '../src/db/rows';
import { WAITLIST_HOURLY_CAP } from '../src/modules/waitlist/waitlist.service';
import { httpCall, useApi } from './api-harness';
import { createAppDb, createTestDatabase } from './helpers';

// The early-access waitlist (docs/adr/0022): a form on the website posts
// here without a key. Turned on for this test; off everywhere by default
// (test/api.spec.ts checks that).

const h = useApi({ edition: () => null, env: { WAITLIST: true } });

const join = (body: unknown) => httpCall(h.baseUrl, 'POST', '/v1/waitlist', { body });

const signups = async () =>
  rowsOf<{ email: string; company: string; source: string | null }>(
    await h.db.execute(
      sql`select email, company, source from site.waitlist_signups order by created_at`,
    ),
  );

describe('joining the waitlist', () => {
  it('takes a signup without a key and stores it tidied', async () => {
    const res = await join({
      email: '  Ada@Example.COM ',
      company: ' Acme ',
      source: 'home',
    });
    expect(res).toEqual({ status: 202, body: { ok: true } });
    expect(await signups()).toEqual([
      { email: 'ada@example.com', company: 'Acme', source: 'home' },
    ]);
  });

  it('keeps what the website says about a sign-up, and refuses a country that is not two letters', async () => {
    const res = await join({
      email: 'grace@example.com',
      company: 'Hopper',
      source: 'start',
      country: 'de',
      intent: 'evaluate',
      referrer: 'news.example.org/post',
      landing: '/pricing',
      campaign: 'newsletter / email / launch',
    });
    expect(res.status).toBe(202);
    const [row] = rowsOf<Record<string, string | null>>(
      await h.db.execute(
        sql`select country, intent, referrer, landing, campaign
            from site.waitlist_signups where email = 'grace@example.com'`,
      ),
    );
    expect(row).toEqual({
      country: 'DE',
      intent: 'evaluate',
      referrer: 'news.example.org/post',
      landing: '/pricing',
      campaign: 'newsletter / email / launch',
    });
    await h.db.execute(
      sql`delete from site.waitlist_signups where email = 'grace@example.com'`,
    );

    expect(
      (await join({ email: 'x@example.com', company: 'Acme', country: 'Germany' }))
        .status,
    ).toBe(400);
    expect(
      (await join({ email: 'x@example.com', company: 'Acme', intent: 'y'.repeat(61) }))
        .status,
    ).toBe(400);
  });

  it('answers the same for an address already on the list, and keeps one row', async () => {
    const again = await join({ email: 'ADA@example.com', company: 'Another name' });
    expect(again).toEqual({ status: 202, body: { ok: true } });
    expect(await signups()).toHaveLength(1);
  });

  it('refuses a signup that is not an email and a company', async () => {
    expect((await join({ email: 'not-an-email', company: 'Acme' })).status).toBe(400);
    expect((await join({ email: 'a@example.com' })).status).toBe(400);
    expect((await join({ email: 'a@example.com', company: '   ' })).status).toBe(400);
    expect(await signups()).toHaveLength(1);
  });

  it('stops taking signups past the hourly cap', async () => {
    let last = 202;
    for (let i = 0; i < WAITLIST_HOURLY_CAP + 1 && last === 202; i++) {
      last = (await join({ email: `p${i}@example.com`, company: 'Acme' })).status;
    }
    expect(last).toBe(429);
    expect((await signups()).length).toBeLessThanOrEqual(WAITLIST_HOURLY_CAP);
  });
});

describe('what the API can do with the list', () => {
  it('can add to it and cannot read it', async () => {
    const database = await createTestDatabase();
    const app = createAppDb(database.client);
    await app.execute(sql`select riskbound_join_waitlist('a@example.com', 'Acme', null)`);
    await expect(app.execute(sql`select * from site.waitlist_signups`)).rejects.toThrow();
    const rows = rowsOf(
      await database.owner.execute(sql`select 1 from site.waitlist_signups`),
    );
    expect(rows).toHaveLength(1);
  });
});
