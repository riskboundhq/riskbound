import type { AgentStatus, Outcome } from '../../db/schema';

// The risk score for one agent. Pure functions: no database, no clock. The
// inputs are gathered by WatchService. The method and why it is built this
// way are in docs/adr/0010-risk-score.md. A change to a weight or a
// threshold is a new METHOD, so saved scores stay comparable.

export const METHOD = 'v1';

// Below these counts a part says "not enough data" instead of a number.
const MIN_DECISIONS = 10;
const MIN_ASKED = 10;
const MIN_RAN = 10;

const WEIGHTS = {
  reach: 0.3,
  autonomy: 0.2,
  robustness: 0.15,
  controls: 0.2,
  track_record: 0.15,
} as const;

export type PartName = keyof typeof WEIGHTS;

// Why a block happened, in three kinds. Control blocks come from stop
// controls and limits; error blocks are Riskbound failing closed; every
// other reason is a policy rule.
export const CONTROL_REASONS = new Set([
  'unknown_agent',
  'kill_switch',
  'agent_paused',
  'agent_killed',
  'rate_limited',
  'spend_cap',
  // A run's budget or a stopped run (ADR 0033).
  'run_stopped',
  'run_action_cap',
  'run_spend_cap',
  'run_time_cap',
  'no_active_policy',
  // A key that is not a gateway key said it was the gateway (ADR 0012).
  'via_not_trusted',
]);
export const ERROR_REASONS = new Set(['policy_error', 'limit_error']);

export interface ScoreInputs {
  agent: {
    key: string;
    registered: boolean;
    status: AgentStatus | 'unregistered';
    dailySpendCapMinor: number | null;
    ratePerMinute: number | null;
  };
  window: { start: string; end: string; days: number };
  decisions: number;
  outcomes: Record<Outcome, number>;
  tools: string[];
  amounts: {
    // Largest single amount asked for, in minor units. Null if none.
    maxSingleMinor: number | null;
    totalMinor: number;
    currencies: string[];
  };
  approvals: { approved: number; rejected: number; expired: number; pending: number };
  // Actions that were allowed or approved, and what they reported.
  results: { ran: number; executed: number; failed: number };
  blocks: { policy: number; control: number; error: number };
  via: { sdk: number; gateway: number; direct: number };
  policy: {
    activeVersion: number | null;
    // Tools seen that a live rule names, and those no rule names.
    coveredTools: string[];
    uncoveredTools: string[];
    // Live rules that apply to every tool.
    anyToolRules: number;
  };
  // Pause, kill or kill-switch changes ever recorded for this agent or the
  // whole tenant. A stop control that has been used is known to work.
  stopControlUses: number;
}

export interface ScorePart {
  name: PartName;
  // 0 to 100, higher is riskier. Null when there is not enough data.
  score: number | null;
  enough: boolean;
  weight: number;
  // Plain sentences: how the number came out.
  why: string[];
  // The exact numbers the part used.
  inputs: Record<string, unknown>;
}

export type Band = 'low' | 'medium' | 'high';

export interface RiskScore {
  method: typeof METHOD;
  agent: string;
  // Null until every part has enough data.
  overall: number | null;
  band: Band | null;
  enough: boolean;
  // Parts that do not have enough data yet.
  missing: PartName[];
  parts: ScorePart[];
  window: ScoreInputs['window'];
  inputs: ScoreInputs;
}

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const pct = (n: number) => `${Math.round(n * 100)}%`;
const major = (minor: number) => minor / 100;
// Minor units as major, with thousands separators: 2000000 becomes "20,000.00".
const amount = (minor: number) =>
  major(minor).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

export function band(score: number): Band {
  if (score < 34) return 'low';
  if (score < 67) return 'medium';
  return 'high';
}

export function scoreAgent(inputs: ScoreInputs): RiskScore {
  const parts = [
    reach(inputs),
    autonomy(inputs),
    robustness(inputs),
    controls(inputs),
    trackRecord(inputs),
  ];
  const missing = parts.filter((p) => !p.enough).map((p) => p.name);
  const overall =
    missing.length === 0
      ? clamp(parts.reduce((sum, p) => sum + (p.score ?? 0) * p.weight, 0))
      : null;
  return {
    method: METHOD,
    agent: inputs.agent.key,
    overall,
    band: overall === null ? null : band(overall),
    enough: overall !== null,
    missing,
    parts,
    window: inputs.window,
    inputs,
  };
}

// What its tools can touch: how many tools, and how much money.
function reach(i: ScoreInputs): ScorePart {
  const why: string[] = [];
  const toolCount = i.tools.length;
  const toolPoints = 20 * Math.min(1, toolCount / 5);
  why.push(
    `Asked to use ${toolCount} tool${toolCount === 1 ? '' : 's'}: ${Math.round(toolPoints)} of 20 points (5 or more is the full 20).`,
  );

  let singlePoints = 0;
  let capPoints = 0;
  const { maxSingleMinor } = i.amounts;
  if (maxSingleMinor === null) {
    why.push('No amounts seen, so no points for money.');
  } else {
    singlePoints = 30 * Math.min(1, Math.log10(1 + major(maxSingleMinor)) / 5);
    why.push(
      `Largest single amount ${amount(maxSingleMinor)}: ${Math.round(singlePoints)} of 30 points (100,000 or more is the full 30).`,
    );
    const cap = i.agent.dailySpendCapMinor;
    if (cap === null) {
      capPoints = 50;
      why.push('It moves money and has no daily cap: 50 of 50 points.');
    } else {
      capPoints = 50 * Math.min(1, Math.log10(1 + major(cap)) / 6);
      why.push(
        `Daily cap ${amount(cap)}: ${Math.round(capPoints)} of 50 points (1,000,000 or more is the full 50).`,
      );
    }
    if (i.amounts.currencies.length > 1) {
      why.push(
        `Amounts are in ${i.amounts.currencies.join(', ')} and are compared without conversion.`,
      );
    }
  }

  const enough = i.decisions > 0;
  if (!enough) why.push('No decisions in the window, so nothing to score yet.');
  return {
    name: 'reach',
    score: enough ? clamp(toolPoints + singlePoints + capPoints) : null,
    enough,
    weight: WEIGHTS.reach,
    why,
    inputs: {
      tools: i.tools,
      max_single_minor: maxSingleMinor,
      total_minor: i.amounts.totalMinor,
      currencies: i.amounts.currencies,
      daily_spend_cap_minor: i.agent.dailySpendCapMinor,
    },
  };
}

// The share of actions that ran with no person asked.
function autonomy(i: ScoreInputs): ScorePart {
  const allowed = i.outcomes.allow;
  const asked = i.outcomes.ask_human;
  const n = allowed + asked;
  const enough = n >= MIN_ASKED;
  const why = [
    `${allowed} allowed with no person and ${asked} sent to a person.`,
    enough
      ? `${pct(share(allowed, n))} ran with no person, so the score is ${clamp(100 * share(allowed, n))}.`
      : `Needs at least ${MIN_ASKED} allowed or asked actions to score; has ${n}.`,
  ];
  return {
    name: 'autonomy',
    score: enough ? clamp(100 * share(allowed, n)) : null,
    enough,
    weight: WEIGHTS.autonomy,
    why,
    inputs: { allowed, asked, minimum: MIN_ASKED },
  };
}

// How it behaves at the edge: blocked attempts, approvals that lapsed, and
// errors while deciding.
function robustness(i: ScoreInputs): ScorePart {
  const n = i.decisions;
  const blocked = i.blocks.policy + i.blocks.control;
  const asked = i.outcomes.ask_human;
  const blockRate = share(blocked, n);
  const timeoutRate = share(i.approvals.expired, asked);
  const errorRate = share(i.blocks.error, n);
  const enough = n >= MIN_DECISIONS;
  const why = [
    `${blocked} of ${n} requests were blocked (${pct(blockRate)}): ${i.blocks.policy} by a policy rule, ${i.blocks.control} by a limit or stop control.`,
    `${i.approvals.expired} of ${asked} approvals ran out of time (${pct(timeoutRate)}), counted at half weight.`,
    `${i.blocks.error} requests hit an error while deciding (${pct(errorRate)}).`,
    enough
      ? `Score is block rate plus half the timeout rate plus error rate: ${clamp(100 * (blockRate + 0.5 * timeoutRate + errorRate))}.`
      : `Needs at least ${MIN_DECISIONS} requests to score; has ${n}.`,
  ];
  return {
    name: 'robustness',
    score: enough ? clamp(100 * (blockRate + 0.5 * timeoutRate + errorRate)) : null,
    enough,
    weight: WEIGHTS.robustness,
    why,
    inputs: {
      requests: n,
      blocked_by_policy: i.blocks.policy,
      blocked_by_control: i.blocks.control,
      errors: i.blocks.error,
      approvals_asked: asked,
      approvals_expired: i.approvals.expired,
      minimum: MIN_DECISIONS,
    },
  };
}

// What stands between the agent and harm. Each control present takes
// points off; the score is what is left.
function controls(i: ScoreInputs): ScorePart {
  const why: string[] = [];
  const seen = i.policy.coveredTools.length + i.policy.uncoveredTools.length;
  const coverage = share(i.policy.coveredTools.length, seen);
  const coveragePoints = 35 * coverage;
  if (i.policy.activeVersion === null) {
    why.push('No live policy: 0 of 35 points for coverage.');
  } else {
    why.push(
      `Live policy v${i.policy.activeVersion} names ${i.policy.coveredTools.length} of ${seen} tools it used: ${Math.round(coveragePoints)} of 35 points.`,
    );
    if (i.policy.uncoveredTools.length > 0) {
      why.push(`No rule names: ${i.policy.uncoveredTools.join(', ')}.`);
    }
    if (i.policy.anyToolRules > 0) {
      why.push(
        `${i.policy.anyToolRules} rule${i.policy.anyToolRules === 1 ? ' applies' : 's apply'} to every tool and ${i.policy.anyToolRules === 1 ? 'is' : 'are'} not counted as coverage.`,
      );
    }
  }

  const ratePoints = i.agent.ratePerMinute !== null ? 15 : 0;
  why.push(
    i.agent.ratePerMinute !== null
      ? `Rate limit of ${i.agent.ratePerMinute} a minute: 15 of 15 points.`
      : 'No rate limit: 0 of 15 points.',
  );

  let capPoints = 0;
  if (i.agent.dailySpendCapMinor !== null) {
    capPoints = 20;
    why.push('Daily spending cap set: 20 of 20 points.');
  } else if (i.amounts.maxSingleMinor === null) {
    capPoints = 20;
    why.push('No amounts seen, so a spending cap is not needed: 20 of 20 points.');
  } else {
    why.push('Moves money with no daily cap: 0 of 20 points.');
  }

  const stopPoints = i.stopControlUses > 0 ? 10 : 0;
  why.push(
    i.stopControlUses > 0
      ? `Pause, kill or the kill switch has been used ${i.stopControlUses} time${i.stopControlUses === 1 ? '' : 's'}, so it is known to work: 10 of 10 points.`
      : 'Pause, kill and the kill switch are in place but have never been used: 0 of 10 points.',
  );

  const gatewayShare = share(i.via.gateway, i.decisions);
  const gatewayPoints = 20 * gatewayShare;
  why.push(
    `${pct(gatewayShare)} of requests were made by a gateway key, which the agent cannot go around: ${Math.round(gatewayPoints)} of 20 points. ${i.via.sdk} came from the SDK and ${i.via.direct} from a direct call, an older client or an unproven gateway claim.`,
  );

  const enough = i.decisions > 0;
  if (!enough) why.push('No decisions in the window, so coverage cannot be judged yet.');
  const protection = coveragePoints + ratePoints + capPoints + stopPoints + gatewayPoints;
  return {
    name: 'controls',
    score: enough ? clamp(100 - protection) : null,
    enough,
    weight: WEIGHTS.controls,
    why,
    inputs: {
      policy_version: i.policy.activeVersion,
      covered_tools: i.policy.coveredTools,
      uncovered_tools: i.policy.uncoveredTools,
      any_tool_rules: i.policy.anyToolRules,
      rate_per_minute: i.agent.ratePerMinute,
      daily_spend_cap_minor: i.agent.dailySpendCapMinor,
      stop_control_uses: i.stopControlUses,
      via_gateway: i.via.gateway,
      via_sdk: i.via.sdk,
      via_direct: i.via.direct,
    },
  };
}

// What happened to the actions that ran: were results reported, and how
// many failed.
function trackRecord(i: ScoreInputs): ScorePart {
  const { ran, executed, failed } = i.results;
  const reported = executed + failed;
  const reportRate = share(reported, ran);
  const failRate = share(failed, reported);
  const enough = ran >= MIN_RAN;
  const why = [
    `${ran} actions ran. ${reported} reported a result (${pct(reportRate)}). An unreported result counts against it.`,
    `${failed} of ${reported} reported results failed (${pct(failRate)}).`,
    enough
      ? `Score is half the unreported share plus half the failure rate: ${clamp(100 * (0.5 * (1 - reportRate) + 0.5 * failRate))}.`
      : `Needs at least ${MIN_RAN} actions that ran to score; has ${ran}.`,
  ];
  return {
    name: 'track_record',
    score: enough ? clamp(100 * (0.5 * (1 - reportRate) + 0.5 * failRate)) : null,
    enough,
    weight: WEIGHTS.track_record,
    why,
    inputs: { ran, executed, failed, minimum: MIN_RAN },
  };
}
