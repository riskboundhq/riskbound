import { AsyncLocalStorage } from 'node:async_hooks';

// Which tenant the database work in progress belongs to. The connection
// layer (connection.ts) sends it to Postgres as app.tenant_id before any
// query runs, and row-level security lets the API see and write only that
// tenant's rows (docs/adr/0015). With no tenant in scope, Postgres gets an
// empty value and the API sees no tenant rows at all: fail closed.
//
// A request gets an empty scope from middleware, and the auth guard binds
// the tenant of the API key to it. Work outside a request (the sealing
// schedule, create-tenant, a Slack button press) names its tenant with
// runWithTenant.

interface TenantScope {
  tenantId: string | null;
}

const storage = new AsyncLocalStorage<TenantScope>();

export class TenantScopeError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checked(tenantId: string): string {
  if (!UUID.test(tenantId)) throw new TenantScopeError('The tenant id is not a UUID');
  return tenantId;
}

export function currentTenantId(): string | null {
  return storage.getStore()?.tenantId ?? null;
}

// Runs fn with database work scoped to one tenant.
export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  return storage.run({ tenantId: checked(tenantId) }, fn);
}

// Runs fn in a scope with no tenant yet, for one request.
export function runInRequestScope<T>(fn: () => T): T {
  return storage.run({ tenantId: null }, fn);
}

// Called by the auth guard once the key is known. A request belongs to one
// tenant: binding a second, different one is refused.
export function bindRequestTenant(tenantId: string): void {
  const scope = storage.getStore();
  if (!scope) throw new TenantScopeError('No request scope to bind a tenant to');
  if (scope.tenantId !== null && scope.tenantId !== tenantId) {
    throw new TenantScopeError('This request is already bound to another tenant');
  }
  scope.tenantId = checked(tenantId);
}
