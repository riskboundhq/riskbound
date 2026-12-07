import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { events, tenants } from '../../src/db/schema';
import { runWithTenant } from '../../src/db/tenant-scope';
import { OidcClient } from '../src/sso/oidc';
import { SamlClient } from '../src/sso/saml';
import type { SsoSecretStore } from '../src/sso/sso-secrets';
import { EnvSsoSecretStore } from '../src/sso/sso-secrets';
import { SsoService } from '../src/sso/sso.service';
import { MockOidcProvider } from '../scripts/mock-oidc-provider';
import type { RoleMap } from '../src/db/schema';
import type { PersonRole } from '../../src/modules/auth/dashboard-sso';
import { createAppDb, setup } from '../../test/helpers';

// SSO sign-in against a local OpenID Connect provider over real HTTP. See
// docs/adr/0016.

const REDIRECT = 'https://dashboard.test/login/sso/callback';
const CLIENT_ID = 'riskbound-dashboard';
const CLIENT_SECRET = 'mock-client-secret';

const opaque = () => randomBytes(32).toString('base64url');

let provider: MockOidcProvider;

beforeAll(async () => {
  provider = await new MockOidcProvider({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    users: [
      { sub: 'u-dana', email: 'dana@example.com', name: 'Dana Reviewer' },
      { sub: 'u-eve', email: 'eve@elsewhere.test', name: 'Eve Outsider' },
      {
        sub: 'u-una',
        email: 'una@example.com',
        name: 'Una Unverified',
        emailVerified: false,
      },
      {
        sub: 'u-ada',
        email: 'ada@example.com',
        name: 'Ada Admin',
        groups: ['staff', 'riskbound-admins'],
      },
      {
        sub: 'u-ann',
        email: 'ann@example.com',
        name: 'Ann Approver',
        groups: ['staff', 'finance-approvers'],
      },
      { sub: 'u-vic', email: 'vic@example.com', name: 'Vic Viewer', groups: 'staff' },
      { sub: 'u-nan', email: 'nan@example.com', name: 'Nan Nobody', groups: ['interns'] },
      {
        sub: 'u-odd',
        email: 'odd@example.com',
        name: 'Odd Claim',
        groups: { admin: true } as never,
      },
    ],
  }).start();
});

afterAll(async () => {
  await provider.stop();
});

afterEach(() => {
  provider.tamper = null;
  provider.signWith = null;
});

async function ssoSetup(
  options: {
    secrets?: SsoSecretStore;
    clientSecretName?: string | null;
    allowedDomains?: string[];
    // Roles. Left out, everyone who signs in is an admin, as these tests
    // assumed before roles existed.
    roleMap?: RoleMap;
    defaultRole?: PersonRole | null;
    roleClaim?: string;
  } = {},
) {
  const t = await setup();
  // No fallback tenant: sign-in starts before anyone knows the tenant, as on
  // the server. Admin calls below name theirs.
  const sso = new SsoService({
    db: createAppDb(t.client),
    clock: t.clock,
    eventLog: t.eventLog,
    oidc: new OidcClient({ requireHttps: false }),
    saml: new SamlClient({ requireHttps: false }),
    secrets:
      options.secrets ?? new EnvSsoSecretStore(JSON.stringify({ acme: CLIENT_SECRET })),
    redirectUris: [REDIRECT],
  });
  await runWithTenant(t.tenantId, () =>
    sso.setSettings(
      t.tenantId,
      {
        loginName: 'Acme',
        issuer: provider.issuer,
        clientId: CLIENT_ID,
        clientSecretName:
          options.clientSecretName === undefined ? 'acme' : options.clientSecretName,
        allowedDomains: options.allowedDomains ?? [],
        requireSso: false,
        roleClaim: options.roleClaim,
        roleMap: options.roleMap,
        defaultRole: options.defaultRole === undefined ? 'admin' : options.defaultRole,
      },
      'admin',
    ),
  );

  // The whole browser round trip, as the dashboard runs it.
  const signIn = async (
    sub: string,
    change: { verifier?: string; nonce?: string; redirectUri?: string } = {},
  ) => {
    const state = opaque();
    const nonce = opaque();
    const verifier = opaque();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const { authorizationUrl } = await sso.start({
      loginName: 'acme',
      redirectUri: REDIRECT,
      state,
      nonce,
      codeChallenge: challenge,
    });
    const back = provider.approve(authorizationUrl, sub);
    expect(back.searchParams.get('state')).toBe(state);
    return sso.finish({
      loginName: 'acme',
      code: back.searchParams.get('code')!,
      codeVerifier: change.verifier ?? verifier,
      redirectUri: change.redirectUri ?? REDIRECT,
      nonce: change.nonce ?? nonce,
    });
  };
  return { ...t, sso, signIn };
}

describe('SSO sign-in', () => {
  it('signs a person in and names them, in the session and in the log', async () => {
    const t = await ssoSetup();
    const result = await t.signIn('u-dana');
    expect(result.token).toMatch(/^rb_user_/);
    expect(result.tenantId).toBe(t.tenantId);
    expect(result.person).toMatchObject({
      issuer: provider.issuer,
      subject: 'u-dana',
      email: 'dana@example.com',
      name: 'Dana Reviewer',
    });

    expect(await t.sso.findSession(result.token)).toEqual({
      tenantId: t.tenantId,
      person: result.person,
    });
    const [signedIn] = await t.db
      .select()
      .from(events)
      .where(eq(events.type, 'sso.signed_in'));
    expect(signedIn!.payload).toMatchObject({
      session_id: result.person.sessionId,
      subject: 'u-dana',
      email: 'dana@example.com',
    });
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({ ok: true });
  });

  it('builds a standard authorization request with PKCE', async () => {
    const t = await ssoSetup();
    const { authorizationUrl } = await t.sso.start({
      loginName: 'ACME',
      redirectUri: REDIRECT,
      state: opaque(),
      nonce: opaque(),
      codeChallenge: opaque(),
    });
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe(`${provider.issuer}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: 'openid email profile',
      code_challenge_method: 'S256',
    });
  });

  it('works for a public client with PKCE and no secret', async () => {
    const publicProvider = await new MockOidcProvider({
      clientId: 'public-client',
      clientSecret: null,
      users: [{ sub: 'u-1', email: 'one@example.com', name: 'One' }],
    }).start();
    try {
      const t = await setup();
      const sso = new SsoService({
        db: t.appDb,
        clock: t.clock,
        eventLog: t.eventLog,
        oidc: new OidcClient({ requireHttps: false }),
        saml: new SamlClient({ requireHttps: false }),
        secrets: new EnvSsoSecretStore(undefined),
        redirectUris: [REDIRECT],
      });
      await sso.setSettings(
        t.tenantId,
        {
          loginName: 'pub',
          issuer: publicProvider.issuer,
          clientId: 'public-client',
          clientSecretName: null,
          allowedDomains: [],
          requireSso: false,
          defaultRole: 'admin',
        },
        'admin',
      );
      const verifier = opaque();
      const nonce = opaque();
      const { authorizationUrl } = await sso.start({
        loginName: 'pub',
        redirectUri: REDIRECT,
        state: opaque(),
        nonce,
        codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      const back = publicProvider.approve(authorizationUrl, 'u-1');
      const result = await sso.finish({
        loginName: 'pub',
        code: back.searchParams.get('code')!,
        codeVerifier: verifier,
        redirectUri: REDIRECT,
        nonce,
      });
      expect(result.person.email).toBe('one@example.com');
    } finally {
      await publicProvider.stop();
    }
  });

  it('ends a session at sign-out and after 12 hours', async () => {
    const t = await ssoSetup();
    const first = await t.signIn('u-dana');
    await runWithTenant(t.tenantId, () =>
      t.sso.signOut(t.tenantId, first.person.sessionId),
    );
    expect(await t.sso.findSession(first.token)).toBeNull();

    const second = await t.signIn('u-dana');
    t.advance(11 * 3600);
    expect(await t.sso.findSession(second.token)).not.toBeNull();
    t.advance(3600 + 1);
    expect(await t.sso.findSession(second.token)).toBeNull();
    expect(await t.sso.findSession('rb_user_made-up')).toBeNull();
  });
});

describe('SSO refuses, and opens no session', () => {
  const refused = async (
    t: Awaited<ReturnType<typeof ssoSetup>>,
    work: Promise<unknown>,
  ) => {
    const err = await work.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    const [sessions] = await t.db
      .select()
      .from(events)
      .where(eq(events.type, 'sso.signed_in'));
    expect(sessions).toBeUndefined();
    return (err as Error).message;
  };

  it('a callback address that is not allowed', async () => {
    const t = await ssoSetup();
    await expect(
      t.sso.start({
        loginName: 'acme',
        redirectUri: 'https://evil.test/callback',
        state: opaque(),
        nonce: opaque(),
        codeChallenge: opaque(),
      }),
    ).rejects.toThrow(/redirect_uri/);
  });

  it('an organisation with no SSO', async () => {
    const t = await ssoSetup();
    await expect(
      t.sso.start({
        loginName: 'nobody',
        redirectUri: REDIRECT,
        state: opaque(),
        nonce: opaque(),
        codeChallenge: opaque(),
      }),
    ).rejects.toThrow(/not found/);
  });

  it('the wrong PKCE verifier or the wrong nonce', async () => {
    const t = await ssoSetup();
    expect(await refused(t, t.signIn('u-dana', { verifier: opaque() }))).toMatch(
      /refused the sign-in/,
    );
    expect(await refused(t, t.signIn('u-dana', { nonce: opaque() }))).toMatch(/nonce/);
  });

  it('an ID token from another issuer, for another client, expired, or unsigned by the provider', async () => {
    const t = await ssoSetup();
    const cases: Array<
      [(c: Record<string, unknown>) => Record<string, unknown>, RegExp]
    > = [
      [(c) => ({ ...c, iss: 'https://other.test' }), /another issuer/],
      [(c) => ({ ...c, aud: 'someone-else' }), /another client/],
      [(c) => ({ ...c, aud: [CLIENT_ID, 'x'], azp: 'x' }), /another party/],
      [(c) => ({ ...c, exp: Math.floor(Date.now() / 1000) - 3600 }), /expired/],
      [(c) => ({ ...c, iat: Math.floor(Date.now() / 1000) + 3600 }), /future/],
      [(c) => ({ ...c, sub: '' }), /no subject/],
    ];
    for (const [change, why] of cases) {
      provider.tamper = change;
      expect(await refused(t, t.signIn('u-dana'))).toMatch(why);
    }
    provider.tamper = null;
    provider.signWith = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    expect(await refused(t, t.signIn('u-dana'))).toMatch(/signature/);
  });

  it('a client secret that is wrong or not on the server', async () => {
    const wrong = await ssoSetup({
      secrets: new EnvSsoSecretStore(JSON.stringify({ acme: 'not-the-secret' })),
    });
    expect(await refused(wrong, wrong.signIn('u-dana'))).toMatch(/refused the sign-in/);

    const missing = await ssoSetup({ secrets: new EnvSsoSecretStore(undefined) });
    expect(await refused(missing, missing.signIn('u-dana'))).toMatch(
      /not on this server/,
    );
  });

  it('an account outside the allowed domains, or with an unverified email', async () => {
    const t = await ssoSetup({ allowedDomains: ['example.com'] });
    expect(await refused(t, t.signIn('u-eve'))).toMatch(/allowed domain/);
    expect(await refused(t, t.signIn('u-una'))).toMatch(/not verified/);
    expect((await t.signIn('u-dana')).person.email).toBe('dana@example.com');
  });
});

describe('roles for people', () => {
  const MAP: RoleMap = {
    admin: ['riskbound-admins'],
    approver: ['finance-approvers'],
    viewer: ['staff'],
  };

  it("gives the highest role one of a person's groups maps to", async () => {
    const t = await ssoSetup({ roleMap: MAP, defaultRole: null });
    // Ada is in staff and in the admins group: admin wins.
    expect((await t.signIn('u-ada')).person.role).toBe('admin');
    expect((await t.signIn('u-ann')).person.role).toBe('approver');
    // A provider may send one group as a plain string.
    expect((await t.signIn('u-vic')).person.role).toBe('viewer');
  });

  it('keeps the role for the session, and writes it to the log', async () => {
    const t = await ssoSetup({ roleMap: MAP, defaultRole: null });
    const ann = await t.signIn('u-ann');
    expect((await t.sso.findSession(ann.token))!.person.role).toBe('approver');
    const signedIn = (await t.db.select().from(events))
      .filter((e) => e.type === 'sso.signed_in')
      .map((e) => e.payload);
    expect(signedIn).toMatchObject([{ subject: 'u-ann', role: 'approver' }]);

    // A change to the mapping does not reach a session that is already open.
    await runWithTenant(t.tenantId, () =>
      t.sso.setSettings(
        t.tenantId,
        {
          loginName: 'Acme',
          issuer: provider.issuer,
          clientId: CLIENT_ID,
          clientSecretName: 'acme',
          allowedDomains: [],
          requireSso: false,
          roleMap: { admin: ['finance-approvers'] },
        },
        'admin',
      ),
    );
    expect((await t.sso.findSession(ann.token))!.person.role).toBe('approver');
    expect((await t.signIn('u-ann')).person.role).toBe('admin');
  });

  it('refuses a person no group gives a role, when there is no default', async () => {
    const t = await ssoSetup({ roleMap: MAP, defaultRole: null });
    await expect(t.signIn('u-nan')).rejects.toMatchObject({
      code: 'no_role',
      status: 403,
    });
    // No groups claim at all, and a claim that is not a list of names.
    await expect(t.signIn('u-dana')).rejects.toMatchObject({ code: 'no_role' });
    await expect(t.signIn('u-odd')).rejects.toMatchObject({ code: 'no_role' });
    // Nobody was let in, and nothing says they were.
    const signedIn = (await t.db.select().from(events)).filter(
      (e) => e.type === 'sso.signed_in',
    );
    expect(signedIn).toEqual([]);
  });

  it('falls back to the default role, when one is set', async () => {
    const t = await ssoSetup({ roleMap: MAP, defaultRole: 'viewer' });
    expect((await t.signIn('u-nan')).person.role).toBe('viewer');
    expect((await t.signIn('u-dana')).person.role).toBe('viewer');
    expect((await t.signIn('u-ada')).person.role).toBe('admin');
  });

  it('reads the claim the tenant names', async () => {
    const t = await ssoSetup({ roleMap: MAP, defaultRole: null, roleClaim: 'roles' });
    // These users send `groups`, not `roles`.
    await expect(t.signIn('u-ada')).rejects.toMatchObject({ code: 'no_role' });
  });

  it('keeps the saved roles when a change to the settings leaves them out', async () => {
    const t = await ssoSetup({ roleMap: MAP, defaultRole: 'viewer' });
    const after = await runWithTenant(t.tenantId, () =>
      t.sso.setSettings(
        t.tenantId,
        {
          loginName: 'Acme',
          issuer: provider.issuer,
          clientId: CLIENT_ID,
          clientSecretName: 'acme',
          allowedDomains: [],
          requireSso: true,
        },
        'admin',
      ),
    );
    expect(after).toMatchObject({
      roleClaim: 'groups',
      roleMap: MAP,
      defaultRole: 'viewer',
    });
    const changes = (await t.db.select().from(events))
      .filter((e) => e.type === 'sso.settings_changed')
      .map((e) => e.payload);
    expect(changes.at(-1)).toMatchObject({
      role_claim: 'groups',
      role_map: MAP,
      default_role: 'viewer',
    });
  });

  it('lets nobody in on a new setup that names no roles', async () => {
    const t = await ssoSetup({ defaultRole: null });
    await expect(t.signIn('u-ada')).rejects.toMatchObject({ code: 'no_role' });
  });
});

describe('SSO settings', () => {
  it('names the secret and never holds it, and records each change', async () => {
    const t = await ssoSetup();
    const settings = await runWithTenant(t.tenantId, () => t.sso.settings(t.tenantId));
    expect(settings).toMatchObject({
      configured: true,
      loginName: 'acme',
      clientSecretName: 'acme',
      clientSecretFound: true,
    });
    expect(JSON.stringify(settings)).not.toContain(CLIENT_SECRET);
    const changes = await t.db
      .select()
      .from(events)
      .where(eq(events.type, 'sso.settings_changed'));
    expect(changes).toHaveLength(1);
    expect(JSON.stringify(changes[0]!.payload)).not.toContain(CLIENT_SECRET);
  });

  it('keeps sign-in names unique across tenants', async () => {
    const t = await ssoSetup();
    const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
    await expect(
      runWithTenant(other!.id, () =>
        t.sso.setSettings(
          other!.id,
          {
            loginName: 'acme',
            issuer: provider.issuer,
            clientId: CLIENT_ID,
            clientSecretName: null,
            allowedDomains: [],
            requireSso: false,
          },
          'admin',
        ),
      ),
    ).rejects.toThrow(/taken/);
  });

  it('refuses an http issuer when https is required', async () => {
    const oidc = new OidcClient({ requireHttps: true });
    await expect(
      oidc.authorizationUrl(
        { issuer: provider.issuer, clientId: CLIENT_ID, clientSecret: null },
        {
          redirectUri: REDIRECT,
          state: opaque(),
          nonce: opaque(),
          codeChallenge: opaque(),
        },
      ),
    ).rejects.toThrow(/https/);
  });
});
