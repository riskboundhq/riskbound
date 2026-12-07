import { generateKeyPairSync } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { events } from '../../src/db/schema';
import { runWithTenant } from '../../src/db/tenant-scope';
import type { PersonRole } from '../../src/modules/auth/dashboard-sso';
import { MockSamlProvider, type MockSamlResponseOptions } from '../scripts/mock-saml-idp';
import { samlAssertions, userSessions, type RoleMap } from '../src/db/schema';
import { OidcClient } from '../src/sso/oidc';
import { cleanIdpCert, SamlClient } from '../src/sso/saml';
import { EnvSsoSecretStore } from '../src/sso/sso-secrets';
import { SsoService } from '../src/sso/sso.service';
import { createAppDb, setup } from '../../test/helpers';

// SAML 2.0 sign-in against a mock identity provider that signs real
// assertions. See the addendum to docs/adr/0016.

const ACS = 'https://dashboard.test/login/sso/saml';
const OIDC_REDIRECT = 'https://dashboard.test/login/sso/callback';
const SP = 'https://riskbound.test/saml/acme';
const state = 'a'.repeat(43);
const GROUPS = 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups';

const provider = new MockSamlProvider({ users: [] });

const ada = {
  nameId: 'ada@example.com',
  attributes: { displayName: 'Ada Admin', [GROUPS]: ['staff', 'riskbound-admins'] },
};
const vic = { nameId: 'vic@example.com', attributes: { [GROUPS]: 'staff' } };
const nan = { nameId: 'nan@example.com', attributes: { [GROUPS]: ['interns'] } };

const MAP: RoleMap = { admin: ['riskbound-admins'], viewer: ['staff'] };

async function samlSetup(
  options: {
    roleMap?: RoleMap;
    defaultRole?: PersonRole | null;
    allowedDomains?: string[];
    requireHttps?: boolean;
  } = {},
) {
  const t = await setup();
  const sso = new SsoService({
    db: createAppDb(t.client),
    clock: t.clock,
    eventLog: t.eventLog,
    oidc: new OidcClient({ requireHttps: false }),
    saml: new SamlClient({ requireHttps: options.requireHttps ?? false }),
    secrets: new EnvSsoSecretStore(undefined),
    redirectUris: [ACS, OIDC_REDIRECT],
  });
  const save = (change: Record<string, unknown> = {}) =>
    runWithTenant(t.tenantId, () =>
      sso.setSettings(
        t.tenantId,
        {
          loginName: 'Acme',
          protocol: 'saml',
          issuer: provider.entityId,
          clientId: SP,
          clientSecretName: null,
          samlEntryPoint: 'https://idp.test/sso',
          samlIdpCert: provider.publicKeyPem,
          allowedDomains: options.allowedDomains ?? [],
          requireSso: false,
          roleClaim: GROUPS,
          roleMap: options.roleMap ?? MAP,
          defaultRole: options.defaultRole === undefined ? null : options.defaultRole,
          ...change,
        },
        'admin',
      ),
    );
  await save();

  // The browser round trip: start, the provider answers, finish.
  const start = () =>
    sso.start({
      loginName: 'acme',
      redirectUri: OIDC_REDIRECT,
      samlRedirectUri: ACS,
      state,
      nonce: 'b'.repeat(43),
      codeChallenge: 'c'.repeat(43),
    });
  const signIn = async (
    user: MockSamlResponseOptions['user'],
    change: Partial<MockSamlResponseOptions> = {},
    finish: { requestId?: string; redirectUri?: string } = {},
  ) => {
    const started = await start();
    const samlResponse = provider.response({
      user,
      requestId: started.requestId!,
      acsUrl: ACS,
      audience: SP,
      issuedAt: t.clock(),
      ...change,
    });
    return sso.finishSaml({
      loginName: 'acme',
      samlResponse,
      requestId: finish.requestId ?? started.requestId!,
      redirectUri: finish.redirectUri ?? ACS,
    });
  };
  return { ...t, sso, save, start, signIn };
}

// The library reads the real clock for an assertion's time limits, so the
// test clock is set to now.
async function now<T extends { advance: (s: number) => void; clock: () => Date }>(t: T) {
  t.advance((Date.now() - t.clock().getTime()) / 1000);
  return t;
}

describe('SAML sign-in', () => {
  it('sends the browser to the provider with a request it can name later', async () => {
    const t = await samlSetup();
    const started = await t.start();
    expect(started.protocol).toBe('saml');
    expect(started.requestId).toMatch(/^_[0-9a-f]{40}$/);
    const url = new URL(started.authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://idp.test/sso');
    expect(url.searchParams.get('RelayState')).toBe(state);
    expect(url.searchParams.get('SAMLRequest')).toBeTruthy();
    // Each sign-in gets its own request.
    expect((await t.start()).requestId).not.toBe(started.requestId);
  });

  it('signs a person in, with the role their groups give, and records it', async () => {
    const t = await now(await samlSetup());
    const result = await t.signIn(ada);
    expect(result.token).toMatch(/^rb_user_/);
    expect(result.person).toMatchObject({
      issuer: provider.entityId,
      subject: 'ada@example.com',
      email: 'ada@example.com',
      name: 'Ada Admin',
      role: 'admin',
    });
    expect(await t.sso.findSession(result.token)).toMatchObject({
      tenantId: t.tenantId,
      person: { role: 'admin', email: 'ada@example.com' },
    });
    const [session] = await t.db.select().from(userSessions);
    expect(session).toMatchObject({ protocol: 'saml', role: 'admin' });
    const [signedIn] = await t.db
      .select()
      .from(events)
      .where(eq(events.type, 'sso.signed_in'));
    expect(signedIn!.payload).toMatchObject({
      subject: 'ada@example.com',
      role: 'admin',
      protocol: 'saml',
    });

    // One group as a single value, and no display name.
    const viewer = await t.signIn(vic);
    expect(viewer.person).toMatchObject({ role: 'viewer', name: null });
  });

  it('refuses a person no group gives a role, and applies the domain rule', async () => {
    const t = await now(await samlSetup());
    await expect(t.signIn(nan)).rejects.toMatchObject({ code: 'no_role' });

    const strict = await now(await samlSetup({ allowedDomains: ['example.org'] }));
    await expect(strict.signIn(ada)).rejects.toMatchObject({ status: 403 });
  });
});

describe('what SAML sign-in refuses', () => {
  const refused = async (
    change: Partial<MockSamlResponseOptions>,
    finish: { requestId?: string; redirectUri?: string } = {},
  ) => {
    const t = await now(await samlSetup());
    await expect(t.signIn(ada, change, finish)).rejects.toMatchObject({ status: 401 });
    // Nobody was let in, and nothing says they were.
    expect(await t.db.select().from(userSessions)).toEqual([]);
  };

  it('an assertion that is not signed', () => refused({ sign: false }));

  it('an assertion signed by another key', () =>
    refused({
      signWith: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
    }));

  it('an assertion changed after it was signed', () =>
    refused({ tamper: (xml) => xml.replace('ada@example.com', 'eve@example.com') }));

  it('a role added after it was signed', () =>
    refused({ tamper: (xml) => xml.replace('>staff<', '>riskbound-admins<') }));

  it('an assertion from another issuer', () =>
    refused({ issuer: 'https://evil.test/saml' }));

  it('an assertion for another service', () =>
    refused({ audience: 'https://other.test/saml' }));

  it('an assertion addressed somewhere else', () =>
    refused({ recipient: 'https://evil.test/acs' }));

  it('an assertion with no recipient at all', () =>
    refused({ tamper: undefined, recipient: '' }));

  it('an answer to a request this browser did not start', () =>
    refused({}, { requestId: `_${'0'.repeat(40)}` }));

  it('a response nobody asked for', () => refused({ requestId: null }));

  it('an assertion past its time', () =>
    refused({
      issuedAt: new Date(Date.now() - 30 * 60_000),
      notOnOrAfter: new Date(Date.now() - 20 * 60_000),
    }));

  it('an assertion that is too old, whatever it says about itself', () =>
    refused({
      issuedAt: new Date(Date.now() - 30 * 60_000),
      notOnOrAfter: new Date(Date.now() + 60 * 60_000),
    }));

  it('a forged assertion placed beside the signed one', () =>
    refused({
      tamper: (xml) => {
        // The classic wrapping attack: keep the signed assertion, and add
        // an unsigned copy naming someone else in front of it.
        const assertion = /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(xml)![0];
        const forged = assertion
          .replace(/<Signature[\s\S]*<\/Signature>/, '')
          .replace(/ID="[^"]+"/, 'ID="_forged"')
          .replace('ada@example.com', 'eve@example.com');
        return xml.replace(assertion, forged + assertion);
      },
    }));

  it('the same assertion a second time', async () => {
    const t = await now(await samlSetup());
    const started = await t.start();
    const samlResponse = provider.response({
      user: ada,
      requestId: started.requestId!,
      acsUrl: ACS,
      audience: SP,
    });
    const finish = () =>
      t.sso.finishSaml({
        loginName: 'acme',
        samlResponse,
        requestId: started.requestId!,
        redirectUri: ACS,
      });
    await finish();
    await expect(finish()).rejects.toMatchObject({ status: 401 });
    expect(await t.db.select().from(userSessions)).toHaveLength(1);
    expect(await t.db.select().from(samlAssertions)).toHaveLength(1);
  });

  it('an address this server does not allow, and a malformed request id', async () => {
    const t = await now(await samlSetup());
    await expect(
      t.signIn(ada, {}, { redirectUri: 'https://evil.test/login/sso/saml' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(t.signIn(ada, {}, { requestId: 'not-an-id' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('the other protocol than the one the organisation uses', async () => {
    const t = await now(await samlSetup());
    await expect(
      t.sso.finish({
        loginName: 'acme',
        code: 'x',
        codeVerifier: 'v'.repeat(43),
        redirectUri: OIDC_REDIRECT,
        nonce: 'n'.repeat(43),
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('SAML settings', () => {
  it('shows the settings, and records a change without the certificate', async () => {
    const t = await samlSetup();
    const saved = await runWithTenant(t.tenantId, () => t.sso.settings(t.tenantId));
    expect(saved).toMatchObject({
      protocol: 'saml',
      issuer: provider.entityId,
      clientId: SP,
      samlEntryPoint: 'https://idp.test/sso',
      samlIdpCert: provider.publicKeyPem.trim(),
    });
    const [change] = (await t.db.select().from(events))
      .filter((e) => e.type === 'sso.settings_changed')
      .map((e) => e.payload);
    expect(change).toMatchObject({
      protocol: 'saml',
      saml_entry_point: 'https://idp.test/sso',
    });
  });

  it('refuses a private key in place of the certificate', async () => {
    const t = await samlSetup();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    await expect(t.save({ samlIdpCert: pem })).rejects.toThrow(/private key/);
    expect(() => cleanIdpCert('not a certificate')).toThrow(/PEM/);
    const saved = await runWithTenant(t.tenantId, () => t.sso.settings(t.tenantId));
    expect(JSON.stringify(saved)).not.toContain('PRIVATE KEY');
  });

  it('needs the sign-in address and the certificate, and https when required', async () => {
    const t = await samlSetup();
    await expect(t.save({ samlEntryPoint: null })).rejects.toThrow(/sign-in address/);
    await expect(t.save({ samlIdpCert: null })).rejects.toThrow(/certificate/);

    const strict = await samlSetup({ requireHttps: true });
    await expect(strict.save({ samlEntryPoint: 'http://idp.test/sso' })).rejects.toThrow(
      /https/,
    );
  });

  it('clears the SAML fields when a tenant goes back to OpenID Connect', async () => {
    const t = await samlSetup();
    const saved = await t.save({
      protocol: 'oidc',
      issuer: 'https://idp.test',
      clientId: 'riskbound-dashboard',
    });
    expect(saved).toMatchObject({
      protocol: 'oidc',
      samlEntryPoint: null,
      samlIdpCert: null,
    });
  });
});
