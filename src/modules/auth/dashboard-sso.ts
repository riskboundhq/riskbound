import { DomainError } from '../../common/errors';

// The port for single sign-on to the dashboard (docs/adr/0016). SSO itself
// is an Enterprise feature in ee/ (docs/adr/0018). Community fills this
// port with NoDashboardSso: no session tokens, and no tenant requires SSO.
// Approvals, keys and the auth guard ask this port, never the SSO code.

export const DASHBOARD_SSO = Symbol('DASHBOARD_SSO');

// A person signed in with SSO, as the identity provider named them.
export interface Person {
  sessionId: string;
  issuer: string;
  subject: string;
  email: string | null;
  name: string | null;
}

// How a person is written in a record: name and email when both are known.
export function personLabel(p: Pick<Person, 'name' | 'email' | 'subject'>): string {
  if (p.name && p.email) return `${p.name} <${p.email}>`;
  return p.email ?? p.name ?? p.subject;
}

export class SsoRequiredError extends DomainError {
  constructor(message: string) {
    super('sso_required', message, 403);
  }
}

export interface DashboardSso {
  // The live session behind a bearer token, with its tenant. Null when the
  // token is not a session token or the session is over.
  findSession(token: string): Promise<{ tenantId: string; person: Person } | null>;
  // Whether a tenant turned off admin-key sign-in for people.
  requiresSso(tenantId: string): Promise<boolean>;
}

// Community: there are no SSO sessions, so every bearer token is checked as
// an API key, and no tenant can require SSO.
export class NoDashboardSso implements DashboardSso {
  async findSession(): Promise<null> {
    return null;
  }

  async requiresSso(): Promise<boolean> {
    return false;
  }
}
