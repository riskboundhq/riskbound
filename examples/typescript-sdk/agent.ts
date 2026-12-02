// A support agent that refunds orders. Every refund goes through Riskbound
// guard() first. The refund policy decides: up to $100 runs, up to $500
// waits for a person, more is blocked (policies/refunds).
//
//   RISKBOUND_API_KEY=rb_agent_... npm start
//   ASK_FOR_APPROVAL=1 RISKBOUND_API_KEY=rb_agent_... npm start
import { createRiskbound, RiskboundBlockedError } from '@riskbound/sdk';
import { money, payments } from './payments.ts';

const apiKey = process.env.RISKBOUND_API_KEY;
if (!apiKey) throw new Error('Set RISKBOUND_API_KEY to an agent key');
const baseUrl = process.env.RISKBOUND_URL ?? 'http://localhost:8200';

const riskbound = createRiskbound({
  apiKey,
  baseUrl,
  approval: { pollIntervalMs: 1000, timeoutMs: 5 * 60_000 },
});

// The agent's name must match an agent registered in Riskbound.
const guardedRefund = riskbound.guard('refund', { agent: 'support-bot' });

// What the agent calls. It never reaches the payments API without a yes.
async function refundOrder(orderId: string, amountMinor: number) {
  const label = `${money(amountMinor)} on ${orderId}`;
  try {
    const result = await guardedRefund(
      { order_id: orderId, amount_minor: amountMinor, currency: 'USD' },
      () => payments.refund(orderId, amountMinor, 'USD'),
    );
    console.log(`${label}: ${result.outcome}, refund ${result.value.id}`);
  } catch (err) {
    if (err instanceof RiskboundBlockedError) {
      console.log(`${label}: blocked (${err.reasons.join(', ')})`);
      return;
    }
    throw err;
  }
}

await refundOrder('ord_1001', 4_000); // $40: allow
await refundOrder('ord_1002', 90_000); // $900: block

if (process.env.ASK_FOR_APPROVAL === '1') {
  console.log('$480 on ord_1003 waits for a person. Approve it in the dashboard,');
  console.log('or with the admin key: see examples/README.md.');
  await refundOrder('ord_1003', 48_000); // $480: ask_human
}

console.log(`Refunds issued: ${payments.issued().length}`);
