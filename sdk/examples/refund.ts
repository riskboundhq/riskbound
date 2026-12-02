import { createRiskbound, RiskboundBlockedError } from '../src';

// Runs the three refund cases from the first use case against a local
// backend. Set RISKBOUND_API_KEY to the agent key printed by `db:seed:dev`.
const riskbound = createRiskbound({
  apiKey: process.env.RISKBOUND_API_KEY ?? '',
  baseUrl: process.env.RISKBOUND_URL ?? 'http://localhost:8200',
  approval: { pollIntervalMs: 1000, timeoutMs: 60_000 },
});

const refund = riskbound.guard('refund', { agent: 'support-bot' });

async function tryRefund(orderId: string, amountMinor: number) {
  const label = `$${(amountMinor / 100).toFixed(2)} for ${orderId}`;
  try {
    const result = await refund(
      { order_id: orderId, amount_minor: amountMinor, currency: 'USD' },
      async () => `refunded ${label}`,
    );
    console.log(`${label}: ${result.outcome} -> ${String(result.value)}`);
  } catch (err) {
    if (err instanceof RiskboundBlockedError) {
      console.log(`${label}: blocked (${err.reasons.join(', ')})`);
      return;
    }
    throw err;
  }
}

async function main() {
  await tryRefund('ord_1001', 4_000); // allow
  await tryRefund('ord_1002', 90_000); // block
  console.log('Next one waits for approval. Resolve it with the admin key.');
  await tryRefund('ord_1003', 48_000); // ask a human
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
