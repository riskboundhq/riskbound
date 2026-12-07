import { randomBytes } from 'node:crypto';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { Clock } from '../../../src/common/clock';
import {
  ConflictError,
  ForbiddenError,
  InvalidInputError,
  NotFoundError,
  UpstreamError,
} from '../../../src/common/errors';
import { sha256 } from '../../../src/common/hash';
import { rowsOf } from '../../../src/db/rows';
import {
  samlAssertions,
  ssoSettings,
  userSessions,
  type RoleMap,
  type SsoProtocol,
} from '../db/schema';
import { runWithTenant } from '../../../src/db/tenant-scope';
import type { Db } from '../../../src/db/types';
import {
  PERSON_ROLES,
  type DashboardSso,
  type Person,
  type PersonRole,
} from '../../../src/modules/auth/dashboard-sso';
import type { EventLog } from '../../../src/modules/decisions/event-log';
import type { OidcClient, OidcIdentity } from './oidc';
import { cleanIdpCert, type SamlClient, type SamlProviderConfig } from './saml';
import type { SsoSecretStore } from './sso-secrets';

// SSO for the dashboard (docs/adr/0016). A tenant names its OpenID Connect
// provider; people sign in there; the dashboard gets a session token that
// names the person. The token works like an admin key for the dashboard,
// but every approval and change it makes records who the person is.

export const SSO = Symbol('SSO');

export interface SsoSettingsInput {
  loginName: string;
  issuer: string;
  clientId: string;
  clientSecretName: string | null;
  allowedDomains: string[];
  requireSso: boolean;
  // Roles for people. Left out, each keeps what is saved, or its default.
  roleClaim?: string;
  roleMap?: RoleMap;
  // The role for a person no group matches. Null: such a person may not
  // sign in.
  defaultRole?: PersonRole | null;
  // oidc when left out. For saml, `issuer` is the provider's entity ID,
  // `clientId` is this service's entity ID, and the two below are needed.
  protocol?: SsoProtocol;
  samlEntryPoint?: string | null;
  samlIdpCert?: string | null;
}

interface SsoLogin {
  tenant_id: string;
  issuer: string;
  client_id: string;
  client_secret_name: string | null;
  allowed_domains: string[];
  role_claim: string;
  role_map: RoleMap;
  default_role: string | null;
  protocol: string;
  saml_entry_point: string | null;
  saml_idp_cert: string | null;
}

const SESSION_HOURS = 12;
// state, nonce, PKCE verifier and challenge: base64url, 43 to 128 characters.
const OPAQUE = /^[A-Za-z0-9_-]{43,128}$/;

export class SsoService implements DashboardSso {
  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      oidc: OidcClient;
      saml: SamlClient;
      secrets: SsoSecretStore;
      // The dashboard callback URLs this server may send people back to.
      redirectUris: string[];
    },
  ) {}

  async settings(tenantId: string) {
    const [row] = await this.deps.db
      .select()
      .from(ssoSettings)
      .where(eq(ssoSettings.tenantId, tenantId));
    if (!row) return { configured: false as const };
    return {
      configured: true as const,
      loginName: row.loginName,
      issuer: row.issuer,
      clientId: row.clientId,
      clientSecretName: row.clientSecretName,
      // Whether the named secret is there, never the secret itself.
      clientSecretFound: row.clientSecretName
        ? (await this.deps.secrets.get(row.clientSecretName)) !== null
        : null,
      allowedDomains: row.allowedDomains,
      requireSso: row.requireSso,
      roleClaim: row.roleClaim,
      roleMap: row.roleMap,
      defaultRole: row.defaultRole,
      protocol: row.protocol,
      samlEntryPoint: row.samlEntryPoint,
      samlIdpCert: row.samlIdpCert,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async setSettings(tenantId: string, input: SsoSettingsInput, actor: string) {
    const now = this.deps.clock();
    const [saved] = await this.deps.db
      .select()
      .from(ssoSettings)
      .where(eq(ssoSettings.tenantId, tenantId));
    const protocol = input.protocol ?? 'oidc';
    const saml =
      protocol === 'saml'
        ? {
            samlEntryPoint: required(input.samlEntryPoint, 'The SAML sign-in address'),
            samlIdpCert: cleanIdpCert(
              required(input.samlIdpCert, 'The identity provider’s signing certificate'),
            ),
          }
        : { samlEntryPoint: null, samlIdpCert: null };
    if (saml.samlEntryPoint) this.deps.saml.checkEntryPoint(saml.samlEntryPoint);
    const values = {
      protocol,
      ...saml,
      roleClaim: input.roleClaim ?? saved?.roleClaim ?? 'groups',
      roleMap: cleanRoleMap(input.roleMap ?? saved?.roleMap ?? {}),
      defaultRole:
        input.defaultRole === undefined
          ? (saved?.defaultRole ?? null)
          : input.defaultRole,
      loginName: input.loginName.toLowerCase(),
      issuer: input.issuer,
      clientId: input.clientId,
      clientSecretName: input.clientSecretName,
      allowedDomains: [...new Set(input.allowedDomains.map((d) => d.toLowerCase()))],
      requireSso: input.requireSso,
      updatedAt: now,
    };
    try {
      await this.deps.db.transaction(async (tx) => {
        await tx
          .insert(ssoSettings)
          .values({ tenantId, ...values })
          .onConflictDoUpdate({ target: ssoSettings.tenantId, set: values });
        await this.deps.eventLog.append(tx, now, {
          tenantId,
          type: 'sso.settings_changed',
          decisionId: null,
          payload: {
            login_name: values.loginName,
            issuer: values.issuer,
            client_id: values.clientId,
            client_secret_name: values.clientSecretName,
            allowed_domains: values.allowedDomains,
            require_sso: values.requireSso,
            protocol: values.protocol,
            saml_entry_point: values.samlEntryPoint,
            role_claim: values.roleClaim,
            role_map: values.roleMap,
            default_role: values.defaultRole,
            actor,
          },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictError('That sign-in name is taken. Choose another one');
      }
      throw err;
    }
    return this.settings(tenantId);
  }

  async requiresSso(tenantId: string): Promise<boolean> {
    const [row] = await this.deps.db
      .select({ requireSso: ssoSettings.requireSso })
      .from(ssoSettings)
      .where(eq(ssoSettings.tenantId, tenantId));
    return row?.requireSso ?? false;
  }

  // Step one: where to send the browser. The dashboard keeps state, nonce
  // and the PKCE verifier; only the challenge comes here.
  async start(request: {
    loginName: string;
    redirectUri: string;
    state: string;
    nonce: string;
    codeChallenge: string;
    // Where a SAML provider posts its answer. Needed only for a tenant
    // that signs in with SAML.
    samlRedirectUri?: string;
  }): Promise<{ authorizationUrl: string; protocol: SsoProtocol; requestId?: string }> {
    this.checkRedirect(request.redirectUri);
    for (const [name, value] of [
      ['state', request.state],
      ['nonce', request.nonce],
      ['code_challenge', request.codeChallenge],
    ] as const) {
      if (!OPAQUE.test(value)) throw new InvalidInputError(`${name} is not valid`);
    }
    const login = await this.findLogin(request.loginName);
    if (login.protocol === 'saml') {
      if (!request.samlRedirectUri) {
        throw new InvalidInputError('saml_redirect_uri is needed for this organisation');
      }
      this.checkRedirect(request.samlRedirectUri);
      const started = await this.deps.saml.authorizationUrl(samlConfig(login), {
        state: request.state,
        callbackUrl: request.samlRedirectUri,
      });
      return { ...started, protocol: 'saml' };
    }
    const authorizationUrl = await this.deps.oidc.authorizationUrl(
      { issuer: login.issuer, clientId: login.client_id, clientSecret: null },
      request,
    );
    return { authorizationUrl, protocol: 'oidc' };
  }

  // Step two: the provider sent the browser back with a code. Trades it,
  // checks the ID token, and opens a session for the person.
  async finish(request: {
    loginName: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
    nonce: string;
  }) {
    this.checkRedirect(request.redirectUri);
    if (!OPAQUE.test(request.codeVerifier) || !OPAQUE.test(request.nonce)) {
      throw new InvalidInputError('code_verifier or nonce is not valid');
    }
    const login = await this.findLogin(request.loginName);
    if (login.protocol !== 'oidc') {
      throw new InvalidInputError(
        'This organisation does not sign in with OpenID Connect',
      );
    }
    let clientSecret: string | null = null;
    if (login.client_secret_name) {
      clientSecret = await this.deps.secrets.get(login.client_secret_name);
      if (!clientSecret) {
        throw new UpstreamError(
          `The SSO client secret "${login.client_secret_name}" is not on this server`,
        );
      }
    }
    const identity = await this.deps.oidc.signIn(
      { issuer: login.issuer, clientId: login.client_id, clientSecret },
      request,
    );
    return this.openSession(login, identity, 'oidc');
  }

  // Step two for SAML: the provider posted its answer to the dashboard,
  // which passes it on with the id of the request this browser started.
  async finishSaml(request: {
    loginName: string;
    samlResponse: string;
    requestId: string;
    redirectUri: string;
  }) {
    this.checkRedirect(request.redirectUri);
    if (!/^_[0-9a-f]{40}$/.test(request.requestId)) {
      throw new InvalidInputError('request_id is not valid');
    }
    const login = await this.findLogin(request.loginName);
    if (login.protocol !== 'saml') {
      throw new InvalidInputError('This organisation does not sign in with SAML');
    }
    const tenantId = login.tenant_id;
    const identity = await this.deps.saml.signIn(
      samlConfig(login),
      {
        samlResponse: request.samlResponse,
        requestId: request.requestId,
        callbackUrl: request.redirectUri,
      },
      // An assertion is accepted once. The row is the lock: of two copies
      // arriving together, one insert wins.
      (key, expiresAt) =>
        runWithTenant(tenantId, async () => {
          await this.deps.db
            .delete(samlAssertions)
            .where(
              and(
                eq(samlAssertions.tenantId, tenantId),
                lt(samlAssertions.expiresAt, this.deps.clock()),
              ),
            );
          const saved = await this.deps.db
            .insert(samlAssertions)
            .values({ tenantId, key, expiresAt })
            .onConflictDoNothing()
            .returning({ key: samlAssertions.key });
          return saved.length === 1;
        }),
    );
    return this.openSession(login, identity, 'saml');
  }

  // The part both protocols share: who may sign in, with which role, and
  // the session and its event.
  private async openSession(
    login: SsoLogin,
    identity: OidcIdentity,
    protocol: SsoProtocol,
  ) {
    if (login.allowed_domains.length > 0) {
      const domain = identity.email?.split('@').pop()?.toLowerCase();
      if (!identity.emailVerified || !domain || !login.allowed_domains.includes(domain)) {
        throw new ForbiddenError(
          'forbidden',
          'This account may not sign in here. Its email is not verified or not in an allowed domain',
        );
      }
    }

    // The role comes from the identity provider's own groups, so who is an
    // admin is decided where the organisation already decides such things.
    const role = roleFor(identity.claims[login.role_claim], login);
    if (!role) {
      throw new ForbiddenError(
        'no_role',
        'This account has no role here. Ask an admin to give one of its groups a role in the sign-in settings',
      );
    }

    const tenantId = login.tenant_id;
    const token = `rb_user_${randomBytes(32).toString('base64url')}`;
    const now = this.deps.clock();
    const expiresAt = new Date(now.getTime() + SESSION_HOURS * 3600 * 1000);
    const session = await runWithTenant(tenantId, () =>
      this.deps.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(userSessions)
          .values({
            tenantId,
            tokenHash: sha256(token),
            issuer: identity.issuer,
            subject: identity.subject,
            email: identity.email,
            name: identity.name,
            role,
            protocol,
            createdAt: now,
            expiresAt,
          })
          .returning({ id: userSessions.id });
        await this.deps.eventLog.append(tx, now, {
          tenantId,
          type: 'sso.signed_in',
          decisionId: null,
          payload: {
            session_id: row!.id,
            issuer: identity.issuer,
            subject: identity.subject,
            email: identity.email,
            name: identity.name,
            role,
            protocol,
          },
        });
        return row!;
      }),
    );
    return {
      token,
      expiresAt: expiresAt.toISOString(),
      tenantId,
      person: {
        sessionId: session.id,
        issuer: identity.issuer,
        subject: identity.subject,
        email: identity.email,
        name: identity.name,
        role,
      } satisfies Person,
    };
  }

  // The live session behind a token, with its tenant. Runs before the
  // tenant is known, so it goes through a function (migration 0010).
  async findSession(token: string): Promise<{ tenantId: string; person: Person } | null> {
    if (!token.startsWith('rb_user_')) return null;
    const [row] = rowsOf<{
      id: string;
      tenant_id: string;
      issuer: string;
      subject: string;
      email: string | null;
      name: string | null;
      role: string;
    }>(
      await this.deps.db.execute(
        sql`select * from riskbound_find_user_session(${sha256(token)}, ${this.deps.clock().toISOString()}::timestamptz)`,
      ),
    );
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      person: {
        sessionId: row.id,
        issuer: row.issuer,
        subject: row.subject,
        email: row.email,
        name: row.name,
        // A value this build does not know gets the least a person can have.
        role: asRole(row.role) ?? 'viewer',
      },
    };
  }

  async signOut(tenantId: string, sessionId: string): Promise<void> {
    await this.deps.db
      .update(userSessions)
      .set({ revokedAt: this.deps.clock() })
      .where(
        and(
          eq(userSessions.tenantId, tenantId),
          eq(userSessions.id, sessionId),
          isNull(userSessions.revokedAt),
        ),
      );
  }

  private checkRedirect(uri: string): void {
    if (!this.deps.redirectUris.includes(uri)) {
      throw new InvalidInputError('redirect_uri is not one this server allows');
    }
  }

  private async findLogin(loginName: string): Promise<SsoLogin> {
    const [row] = rowsOf<SsoLogin>(
      await this.deps.db.execute(
        sql`select * from riskbound_find_sso_login(${loginName.trim().toLowerCase()})`,
      ),
    );
    if (!row) throw new NotFoundError('SSO sign-in for that organisation');
    return row;
  }
}

function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code;
  return code(err) === '23505' || code((err as { cause?: unknown })?.cause) === '23505';
}

const asRole = (value: unknown): PersonRole | null =>
  (PERSON_ROLES as readonly unknown[]).includes(value) ? (value as PersonRole) : null;

// Keeps the three roles, each with a short list of distinct values.
function cleanRoleMap(map: RoleMap): RoleMap {
  const out: RoleMap = {};
  for (const role of PERSON_ROLES) {
    const values = [...new Set((map[role] ?? []).map((v) => v.trim()).filter(Boolean))];
    if (values.length > 0) out[role] = values;
  }
  return out;
}

// The role a sign-in gets: the highest one that a value of the role claim
// gives, otherwise the tenant's default, otherwise none. The claim may be
// one string or a list of them. Anything else names no group.
function roleFor(
  claim: unknown,
  login: Pick<SsoLogin, 'role_map' | 'default_role'>,
): PersonRole | null {
  const groups = new Set(
    (Array.isArray(claim) ? claim : [claim]).filter(
      (v): v is string => typeof v === 'string',
    ),
  );
  for (const role of [...PERSON_ROLES].reverse()) {
    if ((login.role_map[role] ?? []).some((value) => groups.has(value))) return role;
  }
  return asRole(login.default_role);
}

function required(value: string | null | undefined, what: string): string {
  if (!value || !value.trim()) throw new InvalidInputError(`${what} is needed for SAML`);
  return value.trim();
}

function samlConfig(login: SsoLogin): SamlProviderConfig {
  return {
    idpIssuer: login.issuer,
    entryPoint: login.saml_entry_point ?? '',
    idpCert: login.saml_idp_cert ?? '',
    spEntityId: login.client_id,
  };
}
