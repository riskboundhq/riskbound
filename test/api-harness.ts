import type { NestExpressApplication } from '@nestjs/platform-express';
import { JSON_BODY_LIMIT } from '../src/common/body-limit';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createRiskbound } from '../sdk/src';
import { AppModule, PG_POOL, REDIS } from '../src/app.module';
import { DomainErrorFilter } from '../src/common/domain-error.filter';
import { ENV, type Env } from '../src/config/env';
import { tenants } from '../src/db/schema';
import { runWithTenant } from '../src/db/tenant-scope';
import { DB, type Db } from '../src/db/types';
import type { EnterpriseEdition } from '../src/edition/edition';
import { AGENTS, type AgentsService } from '../src/modules/agents/agents.service';
import { API_KEYS, type ApiKeysService } from '../src/modules/auth/api-keys.service';
import { POLICY_STORE, type PolicyStore } from '../src/modules/policy/policy.store';
import { SLACK_API } from '../src/modules/slack/slack-api';
import {
  createAppDb,
  createTestDatabase,
  FakeSlackApi,
  newSigningKey,
  REFUND_POLICY,
} from './helpers';

// The whole API over real HTTP, with the real SDK as the client. Only the
// database connection is swapped, for an in-process Postgres. Shared by the
// Community API test (test/api.spec.ts) and the Enterprise one
// (ee/test/api.spec.ts), which differ only in the edition and the env.

export const SLACK_SECRET = 'api-test-signing-secret';

export const BASE_TEST_ENV: Env = {
  NODE_ENV: 'test',
  PORT: 0,
  DATABASE_URL: 'unused-in-tests',
  REDIS_URL: undefined,
  SLACK_WEBHOOK_URL: undefined,
  APPROVAL_TTL_SECONDS: 900,
  RISKBOUND_MODE: 'multi_tenant',
  WAITLIST: false,
  RISKBOUND_OPERATOR_KEY: undefined,
  CLOUD_FREE_ACTIONS: undefined,
  USAGE_ALERT_WEBHOOK_URL: undefined,
  RISKBOUND_TENANT_NAME: 'Self-hosted',
  EVIDENCE_SIGNER: 'local',
  EVIDENCE_SIGNING_KEY: newSigningKey(),
  // Nothing sealed. Sealing is Enterprise; its test turns it on.
  EVIDENCE_SEALER: 'none',
  EVIDENCE_SEAL_DIR: '.evidence-seals',
  EVIDENCE_SEAL_PREFIX: 'evidence/',
  EVIDENCE_SEAL_RETENTION_DAYS: 2557,
  EVIDENCE_SEAL_INTERVAL_SECONDS: 0,
  EVIDENCE_SEAL_MAX_EVENTS: 10_000,
  EVIDENCE_S3_FORCE_PATH_STYLE: false,
  OTEL_TRACES_EXPORTER: 'none',
  // Slack buttons on, with a fake Slack API.
  SLACK_BOT_TOKEN: 'xoxb-test',
  SLACK_SIGNING_SECRET: SLACK_SECRET,
  SSO_CLIENT_SECRETS: undefined,
  SSO_REDIRECT_URIS: [],
  TRACE_RETENTION_DAYS: 90,
  STRIPE_METER_EVENT: 'checked_actions',
  COVER_PROGRAMME: false,
  COVER_PROGRAMME_CURRENCY: 'USD',
};

export const REFUND = (amountMinor: number) => ({
  order_id: 'ord_1',
  amount_minor: amountMinor,
  currency: 'USD',
});

export interface ApiHarness {
  app: INestApplication;
  baseUrl: string;
  // The owner of the tables, for looking at rows.
  db: Db;
  agentKey: string;
  adminKey: string;
  tenantId: string;
  slackApi: FakeSlackApi;
  env: Env;
}

// Starts the app before the tests of the calling file and stops it after.
// The fields of the returned object are filled in its beforeAll, so read
// them inside tests or later hooks, not at the top of the file.
export function useApi(options: {
  edition: () => Promise<EnterpriseEdition | null> | EnterpriseEdition | null;
  env?: Partial<Env>;
}): ApiHarness {
  const h = { slackApi: new FakeSlackApi() } as ApiHarness;

  beforeAll(async () => {
    h.env = { ...BASE_TEST_ENV, ...options.env };
    // The app gets the database as riskbound_app with no fallback tenant, so
    // every request is scoped only by what the auth guard binds. The test
    // itself looks at rows as the owner.
    const database = await createTestDatabase();
    h.db = database.owner;
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register(await options.edition())],
    })
      .overrideProvider(ENV)
      .useValue(h.env)
      .overrideProvider(PG_POOL)
      .useValue({ end: async () => undefined })
      .overrideProvider(DB)
      .useValue(createAppDb(database.client))
      .overrideProvider(REDIS)
      .useValue(null)
      .overrideProvider(SLACK_API)
      .useValue(h.slackApi)
      .compile();

    // rawBody as in main.ts, for the Slack signature check.
    h.app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
    (h.app as NestExpressApplication).useBodyParser('json', { limit: JSON_BODY_LIMIT });
    h.app.useGlobalFilters(new DomainErrorFilter());
    await h.app.listen(0);
    h.baseUrl = `http://127.0.0.1:${(h.app.getHttpServer().address() as AddressInfo).port}`;

    const [tenant] = await h.db.insert(tenants).values({ name: 'API test' }).returning();
    h.tenantId = tenant!.id;
    await runWithTenant(h.tenantId, async () => {
      const keys = h.app.get<ApiKeysService>(API_KEYS);
      h.agentKey = (await keys.create(h.tenantId, 'agent', 'agent')).key;
      h.adminKey = (await keys.create(h.tenantId, 'admin', 'admin')).key;

      await h.app.get<AgentsService>(AGENTS).register(h.tenantId, {
        key: 'support-bot',
        name: 'Support bot',
        dailySpendCapMinor: 200_000,
        ratePerMinute: 1_000,
      });
      const policies = h.app.get<PolicyStore>(POLICY_STORE);
      const policy = await policies.create(h.tenantId, REFUND_POLICY);
      await policies.activate(h.tenantId, policy.version, 'test');
    });
  });

  afterAll(async () => {
    await h.app?.close();
  });

  return h;
}

// Calls the API and reads the JSON answer.
export async function httpCall(
  baseUrl: string,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  options: { key?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...options.headers,
      ...(options.key ? { authorization: `Bearer ${options.key}` } : {}),
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests check response fields one by one
  const body: any = await res.json().catch(() => null);
  return { status: res.status, body };
}

export const sdkFor = (h: ApiHarness, extra: Record<string, unknown> = {}) =>
  createRiskbound({
    apiKey: h.agentKey,
    baseUrl: h.baseUrl,
    sleep: async () => undefined,
    ...extra,
  });
