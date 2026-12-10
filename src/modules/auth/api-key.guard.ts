import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError } from '../../common/errors';
import type { ApiKeyRole } from '../../db/schema';
import { bindRequestTenant } from '../../db/tenant-scope';
import {
  personRequired,
  RoleRequiredError,
  roleAllows,
  SIGN_IN_RULE,
  type PersonRole,
  type SignInRule,
} from './dashboard-sso';
import { API_KEYS, ApiKeysService, type Principal } from './api-keys.service';

const ROLES_KEY = 'riskbound:roles';

// Restricts a route to keys with one of these roles. Without it, any valid
// key may call the route.
export const Roles = (...roles: ApiKeyRole[]) => SetMetadata(ROLES_KEY, roles);

const PEOPLE_KEY = 'riskbound:people';

// The least role a person signed in with SSO needs for a route. Without
// it, a person needs viewer to read (GET) and admin for anything else, so a
// new route that changes something is closed to viewers and approvers
// unless someone decides otherwise. It never applies to API keys.
export const People = (role: PersonRole) => SetMetadata(PEOPLE_KEY, role);

// The authenticated caller, set by ApiKeyGuard.
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal =>
    ctx.switchToHttp().getRequest<{ principal: Principal }>().principal,
);

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    @Inject(API_KEYS) private readonly apiKeys: ApiKeysService,
    @Inject(SIGN_IN_RULE) private readonly signIn: SignInRule,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      method: string;
      headers: Record<string, string | string[] | undefined>;
      principal?: Principal;
    }>();

    const header = request.headers['authorization'];
    const value = Array.isArray(header) ? header[0] : header;
    const key = value?.startsWith('Bearer ') ? value.slice(7).trim() : null;
    if (!key) throw new UnauthorizedException('Send the API key as a Bearer token');

    // An API key, or the session token of a person: signed in through an
    // identity provider (Enterprise) or with a passkey (docs/adr/0040).
    const session = await this.signIn.findSession(key);
    const principal: Principal | null = session
      ? {
          tenantId: session.tenantId,
          keyId: session.person.sessionId,
          role: 'admin',
          agents: [],
          person: session.person,
        }
      : await this.apiKeys.verify(key);
    if (!principal) throw new UnauthorizedException('Unknown or revoked API key');

    const allowed = this.reflector.getAllAndOverride<ApiKeyRole[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (allowed && !allowed.includes(principal.role)) {
      throw new ForbiddenException(
        `This route needs a key with role: ${allowed.join(' or ')}`,
      );
    }
    // A feed key reads the security feed and nothing else (docs/adr/0042).
    // A route that names no roles is open to every other key, and closed to
    // this one, so a new route never widens what a feed key can do.
    if (principal.role === 'feed' && !allowed) {
      throw new ForbiddenException('A feed key can only read the feed');
    }

    // An organisation can refuse agent keys that are bound to no agent
    // (docs/adr/0034). Such a key then does nothing at all, whatever it asks.
    if (principal.role === 'agent' && !principal.bound && principal.boundKeysOnly) {
      throw new ForbiddenError(
        'key_not_bound',
        'This organisation only accepts agent keys that are bound to an agent. Make a new key for the agent and use that one',
      );
    }

    // A person's role, on top of that. A session counts as an admin key for
    // the check above, so every admin route reaches this one.
    if (principal.person) {
      const reads = request.method === 'GET' || request.method === 'HEAD';
      const needed =
        this.reflector.getAllAndOverride<PersonRole | undefined>(PEOPLE_KEY, [
          context.getHandler(),
          context.getClass(),
        ]) ?? (reads ? 'viewer' : 'admin');
      if (!roleAllows(principal.person.role, needed)) {
        throw new RoleRequiredError(needed, principal.person.role);
      }
    }

    // From here on, every query this request makes is scoped to the key's
    // tenant by row-level security (docs/adr/0015).
    bindRequestTenant(principal.tenantId);

    // A tenant that makes people sign in as themselves turns off admin-key
    // sign-in for people. The dashboard says it is the caller; machines
    // using a key do not, and keep working.
    const client = request.headers['x-riskbound-client'];
    if (!principal.person && client === 'dashboard') {
      const rule = await this.signIn.required(principal.tenantId);
      if (rule) {
        throw personRequired(rule, {
          sso: 'This organisation signs in to the dashboard with SSO. Admin keys are for machines',
          people:
            'People of this organisation sign in to the dashboard with a passkey. Admin keys are for machines',
        });
      }
    }

    await this.apiKeys.markUsed(principal);
    request.principal = principal;
    return true;
  }
}
