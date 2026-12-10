import { DomainError } from '../../common/errors';

// The port for single sign-on to the dashboard (docs/adr/0016). SSO itself
// is an Enterprise feature in ee/ (docs/adr/0018). Community fills this
// port with NoDashboardSso: no session tokens, and no tenant requires SSO.
// Approvals, keys and the auth guard ask this port, never the SSO code.

export const DASHBOARD_SSO = Symbol('DASHBOARD_SSO');

// What a person signed in with SSO may do (docs/adr/0016, addendum).
//   viewer:   read everything.
//   approver: also answer approval requests.
//   admin:    also change policies, agents, keys and settings.
// A role is given at sign-in and holds for the session. API keys have no
// such role: an admin key is for a machine and may do everything.
export const PERSON_ROLES = ['viewer', 'approver', 'admin'] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

// Whether a person with `role` may do what needs `needed`.
export function roleAllows(role: PersonRole, needed: PersonRole): boolean {
  return PERSON_ROLES.indexOf(role) >= PERSON_ROLES.indexOf(needed);
}

// A person signed in with SSO, as the identity provider named them.
export interface Person {
  sessionId: string;
  issuer: string;
  subject: string;
  email: string | null;
  name: string | null;
  role: PersonRole;
}

// How a person is written in a record: name and email when both are known.
export function personLabel(p: Pick<Person, 'name' | 'email' | 'subject'>): string {
  if (p.name && p.email) return `${p.name} <${p.email}>`;
  return p.email ?? p.name ?? p.subject;
}

// A person is signed in, but their role does not cover this.
export class RoleRequiredError extends DomainError {
  constructor(needed: PersonRole, role: PersonRole) {
    super(
      'role_required',
      `This needs the ${needed} role. You are signed in as ${role === 'admin' ? 'an' : 'a'} ${role}`,
      403,
    );
  }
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

// A tenant stopped admin keys signing people in, with its own list of
// people and their passkeys (docs/adr/0040).
export class PersonRequiredError extends DomainError {
  constructor(message: string) {
    super('person_required', message, 403);
  }
}

// Whether a tenant makes people sign in as themselves, and how: through an
// identity provider (Enterprise), or with a passkey from its own list of
// people. Null when an admin key still signs a person in. The auth guard,
// approvals and keys ask this, whichever way the tenant chose.
export const SIGN_IN_RULE = Symbol('SIGN_IN_RULE');
export interface SignInRule {
  required(tenantId: string): Promise<'sso' | 'people' | null>;
  // The live session behind a bearer token, from either way of signing in.
  findSession(token: string): Promise<{ tenantId: string; person: Person } | null>;
}

// The refusal for a caller that is not a person, by which rule is on.
export function personRequired(
  rule: 'sso' | 'people',
  message: { sso: string; people: string },
): DomainError {
  return rule === 'sso'
    ? new SsoRequiredError(message.sso)
    : new PersonRequiredError(message.people);
}
