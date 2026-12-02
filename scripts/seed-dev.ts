import 'dotenv/config';
import { systemClock } from '../src/common/clock';
import { loadEnv } from '../src/config/env';
import { createDb, createPool } from '../src/db/connection';
import { tenants } from '../src/db/schema';
import { AgentsService } from '../src/modules/agents/agents.service';
import { ApiKeysService } from '../src/modules/auth/api-keys.service';
import { GatewayKeysService } from '../src/modules/auth/gateway-keys.service';
import { EventLog } from '../src/modules/decisions/event-log';
import { createSigner } from '../src/modules/evidence/create-signer';
import { PolicyStore } from '../src/modules/policy/policy.store';

// The refund policy from docs/use-case-refunds.md.
const REFUND_POLICY = `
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

// Creates a local tenant with the first use case set up. Prints two keys
// once; they cannot be read back afterwards.
async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed-dev must not run in production');
  }
  // The same config and signer as the API, so the seed's events are signed
  // the same way. To sign locally, run `node scripts/evidence-keygen.ts` and
  // put the two lines it prints in .env.
  const env = loadEnv();
  const eventLog = new EventLog(await createSigner(env));

  const pool = createPool(env.DATABASE_URL);
  const db = createDb(pool);
  try {
    const [tenant] = await db.insert(tenants).values({ name: 'Local dev' }).returning();
    const tenantId = tenant!.id;

    const keys = new ApiKeysService(db);
    const agentKey = await keys.create(tenantId, 'local agent key', 'agent');
    const adminKey = await keys.create(tenantId, 'local admin key', 'admin');

    await new AgentsService(db, systemClock, eventLog).register(tenantId, {
      key: 'support-bot',
      name: 'Support bot',
      dailySpendCapMinor: 200_000,
      ratePerMinute: 30,
    });

    const policies = new PolicyStore(db, systemClock, eventLog);
    const policy = await policies.create(
      tenantId,
      REFUND_POLICY,
      'First use case: refunds',
    );
    await policies.activate(tenantId, policy.version, 'seed-dev');

    const gatewayKey = await new GatewayKeysService(db, systemClock, eventLog).create(
      tenantId,
      { name: 'local gateway key', agents: ['support-bot'] },
    );

    console.log('Tenant:', tenantId);
    console.log('Agent "support-bot" registered, refund policy v1 active.');
    console.log('Agent key (for the SDK):', agentKey.key);
    console.log('Admin key (approvals, policy, kill switch):', adminKey.key);
    console.log('Gateway key (for the gateway, bound to support-bot):', gatewayKey.key);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
