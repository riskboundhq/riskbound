// Three support agents work through their queues. Every action that moves
// money or changes an account goes through Riskbound first.
//
//   RISKBOUND_API_KEY=rb_agent_... npm start                  all three
//   RISKBOUND_API_KEY=rb_agent_... npm start food-delivery    one of them
//
// A request that needs a person waits a few seconds (APPROVAL_WAIT_MS) and
// moves on. Set a longer wait to approve it in the dashboard and see it run.
import {
  createRiskbound,
  RiskboundApprovalTimeoutError,
  RiskboundBlockedError,
} from '@riskbound/sdk';
import { AGENTS, SCENARIOS, TEMPLATES, type Industry } from './scenarios.ts';

const apiKey = process.env.RISKBOUND_API_KEY;
if (!apiKey) throw new Error('Set RISKBOUND_API_KEY to an agent key (npm run setup prints one)');
const baseUrl = process.env.RISKBOUND_URL ?? 'http://localhost:8200';
const waitMs = Number(process.env.APPROVAL_WAIT_MS ?? 3000);

const riskbound = createRiskbound({
  apiKey,
  baseUrl,
  approval: { pollIntervalMs: 1000, timeoutMs: waitMs },
});

function money(minor: unknown, currency: string): string {
  if (typeof minor !== 'number') return '';
  const symbol = currency === 'INR' ? '₹' : '$';
  return `${symbol}${(minor / 100).toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US')}`;
}

// The company's own systems. Each one only prints what it would do.
function backend(tool: string, params: Record<string, unknown>, currency: string): string {
  const amount = money(params.amount_minor ?? params.order_value_minor, currency);
  const target = params.order_id ?? params.trip_id ?? params.customer_id ?? params.partner_id ?? params.driver_id ?? params.account_id;
  return `${tool} ${amount} ${target ?? ''}`.replace(/\s+/g, ' ').trim();
}

const chosen = (process.argv[2] ? [process.argv[2]] : [...TEMPLATES]) as Industry[];
const tally = { allow: 0, ask_human: 0, dry_run: 0, block: 0 };

for (const industry of chosen) {
  const scenario = SCENARIOS[industry];
  if (!scenario) throw new Error(`Unknown industry ${industry}. Use one of: ${TEMPLATES.join(', ')}`);
  const agent = AGENTS.find((a) => a.industry === industry)!;
  console.log(`\n${scenario.title} (agent ${agent.key})`);

  for (const step of scenario.steps) {
    const guarded = riskbound.guard(step.tool, { agent: agent.key });
    const did = backend(step.tool, step.params, scenario.currency);
    process.stdout.write(`  “${step.customer}”\n    → `);
    const preview = step.preview;
    try {
      const result = await guarded(step.params, () => did, preview ? { dryRun: () => preview } : {});
      if (result.outcome === 'dry_run') {
        tally.dry_run++;
        console.log(`DRY RUN: ${result.value}`);
      } else if (result.outcome === 'allow') {
        tally.allow++;
        console.log(`DONE: ${result.value}`);
      } else {
        // A person approved it within the wait. This guard fails closed, so
        // there is no fail_open outcome to count.
        tally.ask_human++;
        console.log(`APPROVED, DONE: ${result.value}`);
      }
    } catch (err) {
      if (err instanceof RiskboundApprovalTimeoutError) {
        tally.ask_human++;
        console.log(`WAITING FOR A PERSON: ${did}. Approve it in the dashboard.`);
      } else if (err instanceof RiskboundBlockedError) {
        tally.block++;
        console.log(`BLOCKED (${err.reasons.join(', ')}): ${did} did not run`);
      } else {
        throw err;
      }
    }
  }
}

console.log(
  `\nAllowed ${tally.allow}, waiting for a person ${tally.ask_human}, dry runs ${tally.dry_run}, blocked ${tally.block}.`,
);
console.log('Every decision is in the dashboard’s decision log and the signed evidence record.');
