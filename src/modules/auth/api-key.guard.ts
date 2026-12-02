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
import type { ApiKeyRole } from '../../db/schema';
import { bindRequestTenant } from '../../db/tenant-scope';
import { DASHBOARD_SSO, SsoRequiredError, type DashboardSso } from './dashboard-sso';
import { API_KEYS, ApiKeysService, type Principal } from './api-keys.service';

const ROLES_KEY = 'riskbound:roles';

// Restricts a route to keys with one of these roles. Without it, any valid
// key may call the route.
export const Roles = (...roles: ApiKeyRole[]) => SetMetadata(ROLES_KEY, roles);

// The authenticated caller, set by ApiKeyGuard.
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal =>
    ctx.switchToHttp().getRequest<{ principal: Principal }>().principal,
);

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    @Inject(API_KEYS) private readonly apiKeys: ApiKeysService,
    @Inject(DASHBOARD_SSO) private readonly sso: DashboardSso,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      principal?: Principal;
    }>();

    const header = request.headers['authorization'];
    const value = Array.isArray(header) ? header[0] : header;
    const key = value?.startsWith('Bearer ') ? value.slice(7).trim() : null;
    if (!key) throw new UnauthorizedException('Send the API key as a Bearer token');

    // An API key, or the session token of a person signed in with SSO.
    // Community has no SSO sessions, so the port always answers null there.
    const session = await this.sso.findSession(key);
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

    // From here on, every query this request makes is scoped to the key's
    // tenant by row-level security (docs/adr/0015).
    bindRequestTenant(principal.tenantId);

    // A tenant that requires SSO turns off admin-key sign-in for people. The
    // dashboard says it is the caller; machines using a key do not, and keep
    // working.
    const client = request.headers['x-riskbound-client'];
    if (
      !principal.person &&
      client === 'dashboard' &&
      (await this.sso.requiresSso(principal.tenantId))
    ) {
      throw new SsoRequiredError(
        'This organisation signs in to the dashboard with SSO. Admin keys are for machines',
      );
    }

    await this.apiKeys.markUsed(principal);
    request.principal = principal;
    return true;
  }
}
