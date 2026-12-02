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

// The demo policy. Refunds follow docs/use-case-refunds.md. Credits follow
// the same shape with lower limits. Each agent is held to its own tool, so a
// call outside its lane, or to a tool nobody granted, is blocked by default.
const DEMO_POLICY = `
@id("refund-small")
permit (principal == Agent::"support-bot", action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 10000 };

@id("refund-needs-approval")
permit (principal == Agent::"support-bot", action == Action::"act_with_approval", resource == Tool::"refund")
when { context.amount_minor <= 50000 };

@id("refund-hard-cap")
forbid (principal, action, resource == Tool::"refund")
when { context.amount_minor > 50000 };

@id("credit-small")
permit (principal == Agent::"billing-bot", action == Action::"act", resource == Tool::"credit")
when { context.amount_minor <= 5000 };

@id("credit-needs-approval")
permit (principal == Agent::"billing-bot", action == Action::"act_with_approval", resource == Tool::"credit")
when { context.amount_minor <= 25000 };

@id("credit-hard-cap")
forbid (principal, action, resource == Tool::"credit")
when { context.amount_minor > 25000 };
`;

const DEMO_AGENTS = [
  {
    key: 'support-bot',
    name: 'Support bot (refunds)',
    dailySpendCapMinor: 2_000_000,
    ratePerMinute: 30,
  },
  {
    key: 'billing-bot',
    name: 'Billing bot (account credits)',
    dailySpendCapMinor: 500_000,
    ratePerMinute: 10,
  },
];

// Creates a fresh demo tenant: one admin key, one agent key, the demo agents
// and a live policy. Every run makes a new tenant, so a run starts clean.
// The last line of output is "RISKBOUND_DEMO <json>" for demo/ to read.
async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed-demo must not run in production');
  }
  // The same config and signer as the API, so the demo's events are signed
  // the same way as the ones the API writes.
  const env = loadEnv();
  const url = env.DATABASE_URL;
  const eventLog = new EventLog(await createSigner(env));

  const pool = createPool(url);
  const db = createDb(pool);
  try {
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const [tenant] = await db
      .insert(tenants)
      .values({ name: `Demo workspace ${stamp} UTC` })
      .returning();
    const tenantId = tenant!.id;

    const keys = new ApiKeysService(db);
    const agentKey = await keys.create(tenantId, 'demo agent key', 'agent');
    const adminKey = await keys.create(tenantId, 'demo admin key', 'admin');

    const registry = new AgentsService(db, systemClock, eventLog);
    for (const agent of DEMO_AGENTS) await registry.register(tenantId, agent);

    const policies = new PolicyStore(db, systemClock, eventLog);
    const policy = await policies.create(
      tenantId,
      DEMO_POLICY,
      'Demo: refunds and account credits',
    );
    await policies.activate(tenantId, policy.version, 'seed-demo');

    // The demo's agents go through the gateway, which decides with this key.
    const gatewayKey = await new GatewayKeysService(db, systemClock, eventLog).create(
      tenantId,
      { name: 'demo gateway key', agents: DEMO_AGENTS.map((a) => a.key) },
    );

    console.log('Tenant:', tenantId);
    console.log(`Agents: ${DEMO_AGENTS.map((a) => a.key).join(', ')}. Policy v1 live.`);
    console.log(
      'RISKBOUND_DEMO ' +
        JSON.stringify({
          tenantId,
          tenantName: tenant!.name,
          agentKey: agentKey.key,
          adminKey: adminKey.key,
          gatewayKey: gatewayKey.key,
          agents: DEMO_AGENTS,
        }),
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
