import { createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import path from 'node:path';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { verifyExport } from '../scripts/verify-evidence';
import * as schema from '../src/db/schema';
import { currentTenantId } from '../src/db/tenant-scope';
import type { Db } from '../src/db/types';
import { AgentsService } from '../src/modules/agents/agents.service';
import { AlertsService } from '../src/modules/alerts/alerts.service';
import type { AlertNotifier, RaisedAlert } from '../src/modules/alerts/notifier';
import { ApprovalsService } from '../src/modules/approvals/approvals.service';
import type {
  ApprovalNotifier,
  ApprovalRequest,
} from '../src/modules/approvals/notifier';
import { ApiKeysService, type Principal } from '../src/modules/auth/api-keys.service';
import { GatewayKeysService } from '../src/modules/auth/gateway-keys.service';
import { BehaviourService } from '../src/modules/behaviour/behaviour.service';
import { DecisionsService } from '../src/modules/decisions/decisions.service';
import { EventLog } from '../src/modules/decisions/event-log';
import { EvidenceService } from '../src/modules/evidence/evidence.service';
import {
  LocalEd25519Signer,
  type EventSignature,
  type EventSigner,
  type SigningPublicKey,
} from '../src/modules/evidence/signer';
import { SigningKeyStore } from '../src/modules/evidence/signing-keys';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { PolicyStore } from '../src/modules/policy/policy.store';
import { PolicyReplayService } from '../src/modules/policy/replay';
import type {
  SlackApi,
  SlackMessage,
  SlackResponse,
} from '../src/modules/slack/slack-api';
import { DeterministicFailureGrouper } from '../src/modules/watch/failure-grouper';
import { WatchService } from '../src/modules/watch/watch.service';

// The refund policy from docs/use-case-refunds.md.
export const REFUND_POLICY = `
@id("refund-small")
permit (principal, action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 10000 };

@id("refund-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"refund")
when { context.amount_minor <= 50000 };

@id("refund-hard-cap")
forbid (principal, action, resource == Tool::"refund")
when { context.amount_minor > 50000 };
`;

// A real Postgres running inside the test process, with the real migrations
// applied. No Docker and no mocks of the database. This handle is the owner
// of the tables, which row-level security does not bind: tests use it to
// look at or tamper with any row. Services get appDb (below).
export async function createTestDb(): Promise<Db> {
  return (await createTestDatabase()).owner;
}

export async function createTestDatabase() {
  const client = new PGlite();
  const owner = drizzle(client, { schema });
  await migrate(owner, { migrationsFolder: path.resolve(__dirname, '../drizzle') });
  return { client, owner: owner as unknown as Db };
}

// What the API connects as, on the same in-process Postgres: every query
// and transaction runs as riskbound_app with app.tenant_id set from the
// tenant in scope (src/db/tenant-scope.ts), as src/db/connection.ts does on
// a real pool. Row-level security applies in full.
//
// `fallbackTenant` stands in for the auth guard in tests that call services
// directly: it is the tenant used when none is in scope. Leave it out to
// get exactly the app's behaviour, where no scope means no rows.
export function createAppDb(
  client: PGlite,
  fallbackTenant: () => string | null = () => null,
): Db {
  const scope = async (tx: Transaction) => {
    await tx.query('set local role riskbound_app');
    await tx.query("select set_config('app.tenant_id', $1, true)", [
      currentTenantId() ?? fallbackTenant() ?? '',
    ]);
  };
  // PGlite runs one transaction at a time, so a query outside a transaction
  // becomes a short one of its own, and the role and tenant cannot leak.
  const scoped = new Proxy(client, {
    get(target, prop) {
      if (prop === 'query') {
        return (query: string, params?: unknown[], options?: object) =>
          target.transaction(async (tx) => {
            await scope(tx);
            return tx.query(query, params, options);
          });
      }
      if (prop === 'transaction') {
        return <T>(fn: (tx: Transaction) => Promise<T>) =>
          target.transaction(async (tx) => {
            await scope(tx);
            return fn(tx);
          });
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return drizzle(scoped, { schema }) as unknown as Db;
}

export class RecordingNotifier implements ApprovalNotifier {
  readonly sent: ApprovalRequest[] = [];
  failNext = false;

  async notify(request: ApprovalRequest): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('notifier is down');
    }
    this.sent.push(request);
  }
}

// Records each alert people would have been told about.
export class RecordingAlertNotifier implements AlertNotifier {
  readonly sent: RaisedAlert[] = [];
  failNext = false;

  async notify(alert: RaisedAlert): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('alert notifier is down');
    }
    this.sent.push(alert);
  }
}

// Records what would have gone to Slack.
export class FakeSlackApi implements SlackApi {
  readonly posted: SlackMessage[] = [];
  readonly responses: Array<{ url: string; response: SlackResponse }> = [];
  async postMessage(message: SlackMessage) {
    this.posted.push(message);
  }
  async respond(url: string, response: SlackResponse) {
    this.responses.push({ url, response });
  }
}

// A fresh Ed25519 key, as base64 PKCS#8 DER, the way EVIDENCE_SIGNING_KEY
// takes it.
export function newSigningKey(): string {
  const { privateKey } = generateKeyPairSync('ed25519');
  return privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
}

// A real local signer that can be told to fail, like KMS being down.
export class SwitchableSigner implements EventSigner {
  readonly inner = new LocalEd25519Signer(newSigningKey());
  failing = false;

  async sign(digest: Uint8Array): Promise<EventSignature> {
    if (this.failing) throw new Error('signer is down');
    return this.inner.sign(digest);
  }

  publicKey(): Promise<SigningPublicKey> {
    return this.inner.publicKey();
  }
}

// One tenant with the first use case set up: a support bot with a daily cap
// of $2,000 and 30 actions a minute, and the refund policy live.
// Events are signed by a real local key unless `signer` is null. Nothing is
// sealed: sealing is Enterprise, and ee/test/helpers.ts adds it.
export async function setup(
  options: {
    withPolicy?: boolean;
    signer?: EventSigner | null;
  } = {},
) {
  const database = await createTestDatabase();
  const db = database.owner;
  let defaultTenant: string | null = null;
  // Services see the database as the API does, under row-level security,
  // with this tenant standing in for the one the auth guard would bind.
  const appDb = createAppDb(database.client, () => defaultTenant);
  const signer = options.signer === undefined ? new SwitchableSigner() : options.signer;
  const eventLog = new EventLog(signer);
  let now = new Date('2026-12-01T10:00:00.000Z');
  const clock = () => now;
  const advance = (seconds: number) => {
    now = new Date(now.getTime() + seconds * 1000);
  };

  const [tenant] = await db.insert(schema.tenants).values({ name: 'Test' }).returning();
  const tenantId = tenant!.id;
  defaultTenant = tenantId;

  const policies = new PolicyStore(appDb, clock, eventLog);
  const alertNotifier = new RecordingAlertNotifier();
  const alerts = new AlertsService(appDb, clock, eventLog, alertNotifier);
  const agents = new AgentsService(appDb, clock, eventLog, alerts);
  const approvals = new ApprovalsService(appDb, clock, eventLog);
  // Registered before the first event, as the app does at startup.
  const signingKeys = new SigningKeyStore(appDb);
  if (signer) await signingKeys.register(await signer.publicKey(), clock());
  const evidence = new EvidenceService(appDb, signingKeys, clock, null);
  const apiKeys = new ApiKeysService(appDb, clock);
  const gatewayKeys = new GatewayKeysService(appDb, clock, eventLog);
  const notifier = new RecordingNotifier();
  const behaviour = new BehaviourService({ db: appDb, clock });
  const limiter = new InMemoryRateLimiter(clock);
  const replay = new PolicyReplayService(appDb, policies, limiter, clock);
  const decisions = new DecisionsService({
    db: appDb,
    policies,
    limiter,
    notifier,
    clock,
    approvalTtlSeconds: 900,
    eventLog,
    behaviour,
    alerts,
  });

  const watch = new WatchService(
    appDb,
    policies,
    new DeterministicFailureGrouper(),
    clock,
    alerts,
  );

  await agents.register(tenantId, {
    key: 'support-bot',
    name: 'Support bot',
    dailySpendCapMinor: 200_000,
    ratePerMinute: 30,
  });
  if (options.withPolicy ?? true) {
    const policy = await policies.create(tenantId, REFUND_POLICY);
    await policies.activate(tenantId, policy.version, 'test');
  }

  const refund = (amountMinor: number, extra: Record<string, unknown> = {}) =>
    decisions.decide(tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: amountMinor, currency: 'USD', ...extra },
    });

  // A gateway key bound to these agents, as the auth guard would see it.
  const gatewayCaller = async (bound: string[] = ['support-bot']) => {
    const created = await gatewayKeys.create(tenantId, {
      name: 'gateway',
      agents: bound,
    });
    const principal: Principal | null = await apiKeys.verify(created.key);
    if (!principal) throw new Error('the new gateway key did not verify');
    return { ...created, principal };
  };

  return {
    db,
    appDb,
    client: database.client,
    tenantId,
    clock,
    advance,
    policies,
    agents,
    approvals,
    apiKeys,
    gatewayKeys,
    gatewayCaller,
    notifier,
    decisions,
    refund,
    signer,
    eventLog,
    evidence,
    signingKeys,
    watch,
    behaviour,
    alerts,
    alertNotifier,
    replay,
  };
}

export type Setup = Awaited<ReturnType<typeof setup>>;

// The tenant's events as stored, oldest first.
export const rowsOf = (t: Pick<Setup, 'db' | 'tenantId'>) =>
  t.db
    .select()
    .from(schema.events)
    .where(eq(schema.events.tenantId, t.tenantId))
    .orderBy(asc(schema.events.seq));

export const publicKeyOf = async (t: Pick<Setup, 'signer'>): Promise<KeyObject> =>
  createPublicKey((await t.signer!.publicKey()).publicKeyPem);

// Endpoint and standalone verifier, side by side on the same data.
export async function checkBoth(
  t: Pick<Setup, 'evidence' | 'signer' | 'tenantId'>,
  keys?: KeyObject[],
) {
  const endpoint = await t.evidence.verify(t.tenantId);
  const standalone = verifyExport(
    await t.evidence.exportLines(t.tenantId),
    keys ?? [await publicKeyOf(t)],
  );
  return { endpoint, standalone };
}
