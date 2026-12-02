import { randomBytes } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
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
import { ssoSettings, userSessions } from '../db/schema';
import { runWithTenant } from '../../../src/db/tenant-scope';
import type { Db } from '../../../src/db/types';
import type { DashboardSso, Person } from '../../../src/modules/auth/dashboard-sso';
import type { EventLog } from '../../../src/modules/decisions/event-log';
import type { OidcClient } from './oidc';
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
}

interface SsoLogin {
  tenant_id: string;
  issuer: string;
  client_id: string;
  client_secret_name: string | null;
  allowed_domains: string[];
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
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async setSettings(tenantId: string, input: SsoSettingsInput, actor: string) {
    const now = this.deps.clock();
    const values = {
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
  }): Promise<{ authorizationUrl: string }> {
    this.checkRedirect(request.redirectUri);
    for (const [name, value] of [
      ['state', request.state],
      ['nonce', request.nonce],
      ['code_challenge', request.codeChallenge],
    ] as const) {
      if (!OPAQUE.test(value)) throw new InvalidInputError(`${name} is not valid`);
    }
    const login = await this.findLogin(request.loginName);
    const authorizationUrl = await this.deps.oidc.authorizationUrl(
      { issuer: login.issuer, clientId: login.client_id, clientSecret: null },
      request,
    );
    return { authorizationUrl };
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

    if (login.allowed_domains.length > 0) {
      const domain = identity.email?.split('@').pop()?.toLowerCase();
      if (!identity.emailVerified || !domain || !login.allowed_domains.includes(domain)) {
        throw new ForbiddenError(
          'forbidden',
          'This account may not sign in here. Its email is not verified or not in an allowed domain',
        );
      }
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
