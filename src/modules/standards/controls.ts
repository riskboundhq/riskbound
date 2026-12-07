import type { EventSample, SampleKind, TenantEvidence } from './evidence-collector';
import type { ControlId } from './types';

// The Riskbound controls a framework item can point to, what each does, and
// how its evidence is read from a tenant's records. See docs/adr/0013.

// What the records show for one control in the window.
//   in_use:      the records show the control acting in the window.
//   no_activity: the control is on, but nothing in the window shows it act.
//   off:         the control is not set up for this tenant or this server.
//   failing:     a check of the control fails now, such as a broken chain.
export type ControlStatus = 'in_use' | 'no_activity' | 'off' | 'failing';

export interface Figure {
  label: string;
  value: number | string | boolean | null;
}

export interface ControlEvidence {
  control: ControlId;
  status: ControlStatus;
  summary: string;
  figures: Figure[];
  samples: EventSample[];
}

export interface Control {
  id: ControlId;
  name: string;
  // What it does, in a sentence or two, and its limits.
  what: string;
  // Where it lives in the code, for a reviewer.
  where: string;
  read(e: TenantEvidence): Omit<ControlEvidence, 'control'>;
}

const reasons = (e: TenantEvidence, names: string[]) =>
  names.reduce((n, r) => n + (e.decisions.blockReasons[r] ?? 0), 0);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const pick = (e: TenantEvidence, kind: SampleKind) => e.samples[kind];

export const CONTROLS: Record<ControlId, Control> = {
  'agent-registry': {
    id: 'agent-registry',
    name: 'Agent registry',
    what: 'Only agents registered for the tenant and active may act. A request from an unknown agent is blocked.',
    where: 'src/modules/agents, decision pipeline step 2',
    read(e) {
      const blocked = reasons(e, ['unknown_agent']);
      return {
        status: e.agents.total === 0 ? 'off' : 'in_use',
        summary: `${plural(e.agents.total, 'agent')} registered. ${blocked} requests from unknown agents blocked in the window.`,
        figures: [
          { label: 'Agents registered', value: e.agents.total },
          ...Object.entries(e.agents.byStatus).map(([status, n]) => ({
            label: `Agents ${status}`,
            value: n,
          })),
          { label: 'Blocked: unknown agent', value: blocked },
        ],
        samples: pick(e, 'unknown_agent_blocks'),
      };
    },
  },
  'agent-inventory': {
    id: 'agent-inventory',
    name: 'Agent inventory (Watch)',
    what: 'Lists every agent registered or seen, the tools it called and how its requests ended. It sees only agents that ask Riskbound.',
    where: 'src/modules/watch, GET /v1/watch/inventory',
    read(e) {
      return {
        status: e.agents.total + e.agents.seenAgents === 0 ? 'no_activity' : 'in_use',
        summary: `${plural(e.agents.seenAgents, 'agent')} and ${plural(e.agents.seenTools, 'tool')} seen in decisions in the window.`,
        figures: [
          { label: 'Agents registered', value: e.agents.total },
          { label: 'Agents seen in the window', value: e.agents.seenAgents },
          { label: 'Tools seen in the window', value: e.agents.seenTools },
        ],
        samples: [],
      };
    },
  },
  'policy-check': {
    id: 'policy-check',
    name: 'Policy check on every action',
    what: "Each action is checked against the tenant's live Cedar policy before it runs, with four outcomes: allow, ask_human, dry_run, block. It checks what the agent declares: the tool and its params.",
    where: 'src/modules/policy, src/modules/decisions',
    read(e) {
      const d = e.decisions;
      return {
        status:
          e.policies.activeVersion === null
            ? 'off'
            : d.policyEvaluated > 0
              ? 'in_use'
              : 'no_activity',
        summary: `${plural(d.total, 'decision')} in the window, ${d.policyEvaluated} checked against policy versions ${d.policyVersions.join(', ') || 'none'}.`,
        figures: [
          { label: 'Decisions', value: d.total },
          { label: 'Checked against a policy', value: d.policyEvaluated },
          ...['allow', 'ask_human', 'dry_run', 'block'].map((o) => ({
            label: `Outcome ${o}`,
            value: d.byOutcome[o] ?? 0,
          })),
          { label: 'Live policy version', value: e.policies.activeVersion },
        ],
        samples: pick(e, 'policy_decisions'),
      };
    },
  },
  'policy-versioning': {
    id: 'policy-versioning',
    name: 'Versioned policies',
    what: 'A policy is never edited in place. Each change is a new version, and making one live is a signed event naming who did it.',
    where: 'src/modules/policy/policy.store.ts',
    read(e) {
      const p = e.policies;
      return {
        status:
          p.versionsTotal === 0
            ? 'off'
            : p.activationsInWindow > 0
              ? 'in_use'
              : 'no_activity',
        summary: `${plural(p.versionsTotal, 'version')} in all. ${p.activationsInWindow} made live in the window. Live now: ${p.activeVersion ?? 'none'}.`,
        figures: [
          { label: 'Versions', value: p.versionsTotal },
          { label: 'Made live in the window', value: p.activationsInWindow },
          { label: 'Live version', value: p.activeVersion },
          { label: 'Live version source hash', value: p.activeSourceHash },
          { label: 'Live since', value: p.activatedAt },
        ],
        samples: pick(e, 'policy_activations'),
      };
    },
  },
  'human-approval': {
    id: 'human-approval',
    name: 'Human approval (ask_human)',
    what: 'Actions the policy marks ask_human wait for a named person to approve or deny, from the dashboard, the API or Slack. Unanswered requests expire and the action does not run.',
    where: 'src/modules/approvals, src/modules/slack',
    read(e) {
      const a = e.approvals;
      const answered = a.resolved.approved + a.resolved.rejected;
      return {
        status: a.opened + answered + a.expired === 0 ? 'no_activity' : 'in_use',
        summary: `${plural(a.opened, 'approval')} opened in the window: ${a.resolved.approved} approved, ${a.resolved.rejected} denied, ${a.expired} expired. ${a.pendingNow} pending now.`,
        figures: [
          { label: 'Opened', value: a.opened },
          { label: 'Approved', value: a.resolved.approved },
          { label: 'Denied', value: a.resolved.rejected },
          { label: 'Expired', value: a.expired },
          { label: 'Pending now', value: a.pendingNow },
          ...Object.entries(a.byChannel).map(([channel, n]) => ({
            label: `Answered by ${channel}`,
            value: n,
          })),
        ],
        samples: pick(e, 'approvals'),
      };
    },
  },
  'rate-limit': {
    id: 'rate-limit',
    name: 'Rate limit per agent',
    what: 'An agent may make at most a set number of requests a minute. Over that, the action is blocked.',
    where: 'src/modules/limits/rate-limiter.ts',
    read(e) {
      const blocked = reasons(e, ['rate_limited']);
      return {
        status:
          e.agents.withRateLimit === 0 ? 'off' : blocked > 0 ? 'in_use' : 'no_activity',
        summary: `${e.agents.withRateLimit} of ${plural(e.agents.total, 'agent')} have a rate limit. ${plural(blocked, 'action')} blocked by it in the window.`,
        figures: [
          { label: 'Agents with a rate limit', value: e.agents.withRateLimit },
          { label: 'Blocked: rate limit', value: blocked },
        ],
        samples: pick(e, 'limit_blocks').filter((s) => firstReason(s) === 'rate_limited'),
      };
    },
  },
  'spend-cap': {
    id: 'spend-cap',
    name: 'Daily spending cap per agent',
    what: "An agent's actions that move money count against a daily cap in minor units. Over the cap, the action is blocked. Currencies are not converted.",
    where: 'src/modules/limits/spend.ts',
    read(e) {
      const blocked = reasons(e, ['spend_cap']);
      return {
        status:
          e.agents.withSpendCap === 0 ? 'off' : blocked > 0 ? 'in_use' : 'no_activity',
        summary: `${e.agents.withSpendCap} of ${plural(e.agents.total, 'agent')} have a daily cap. ${plural(blocked, 'action')} blocked by it in the window.`,
        figures: [
          { label: 'Agents with a daily cap', value: e.agents.withSpendCap },
          { label: 'Blocked: spending cap', value: blocked },
        ],
        samples: pick(e, 'limit_blocks').filter((s) => firstReason(s) === 'spend_cap'),
      };
    },
  },
  'kill-switch': {
    id: 'kill-switch',
    name: 'Kill switch, pause and kill',
    what: 'A tenant-wide switch blocks every agent at once, and one agent can be paused or killed. Each change is a signed event naming who made it. It stops new actions; it cannot undo one that already ran.',
    where: 'src/modules/agents/agents.service.ts',
    read(e) {
      const k = e.killSwitch;
      const blocked = reasons(e, ['kill_switch', 'agent_paused', 'agent_killed']);
      const used = k.changesInWindow + k.agentStatusChanges + blocked;
      return {
        status: used > 0 ? 'in_use' : 'no_activity',
        summary: `Kill switch is ${k.on ? 'on' : 'off'} now. ${plural(k.changesInWindow, 'switch change')} and ${plural(k.agentStatusChanges, 'agent status change')} in the window. ${plural(blocked, 'action')} blocked while stopped.`,
        figures: [
          { label: 'Kill switch on now', value: k.on },
          { label: 'Kill switch changes', value: k.changesInWindow },
          { label: 'Agent status changes', value: k.agentStatusChanges },
          { label: 'Blocked while stopped', value: blocked },
        ],
        samples: pick(e, 'stops'),
      };
    },
  },
  'fail-closed': {
    id: 'fail-closed',
    name: 'Fail closed',
    what: 'When a check cannot reach a clear allow, because a limit store or the policy failed or no policy is live, the action is blocked.',
    where: 'src/modules/decisions/decisions.service.ts, ADR 0003',
    read(e) {
      const blocked = reasons(e, ['limit_error', 'policy_error', 'no_active_policy']);
      return {
        // Built into the pipeline: always on. A block here is the control
        // working, not a failure of it.
        status: blocked > 0 ? 'in_use' : 'no_activity',
        summary: `${plural(blocked, 'action')} blocked because a check could not complete or no policy was live.`,
        figures: [
          {
            label: 'Blocked: limit error',
            value: e.decisions.blockReasons.limit_error ?? 0,
          },
          {
            label: 'Blocked: policy error',
            value: e.decisions.blockReasons.policy_error ?? 0,
          },
          {
            label: 'Blocked: no live policy',
            value: e.decisions.blockReasons.no_active_policy ?? 0,
          },
        ],
        samples: pick(e, 'error_blocks'),
      };
    },
  },
  'decision-log': {
    id: 'decision-log',
    name: 'Hash-chained decision log',
    what: 'Every decision, approval, result and control change is appended to a per-tenant log where each event holds the hash of the one before. Never updated or deleted.',
    where: 'src/modules/decisions/event-log.ts, ADR 0004',
    read(e) {
      const v = e.verify;
      return {
        status: !v.chainOk ? 'failing' : e.events.total > 0 ? 'in_use' : 'no_activity',
        summary: v.chainOk
          ? `${plural(e.events.total, 'event')} in the window. The chain holds over all ${v.checked} events.`
          : `The chain is broken at event ${v.brokenAtSeq}.`,
        figures: [
          { label: 'Events in the window', value: e.events.total },
          { label: 'First event in the window', value: e.events.firstSeq },
          { label: 'Last event in the window', value: e.events.lastSeq },
          { label: 'Events checked (whole log)', value: v.checked },
          { label: 'Chain intact', value: v.chainOk },
          { label: 'Head event', value: v.headSeq },
          { label: 'Head hash', value: v.headHash },
        ],
        samples: pick(e, 'decisions'),
      };
    },
  },
  'signed-evidence': {
    id: 'signed-evidence',
    name: 'Signed evidence',
    what: 'Each event is signed when it is written, so anyone with the public key can check the log without trusting our database. Production signs with a local key for now; KMS is not live yet.',
    where: 'src/modules/evidence, ADR 0007',
    read(e) {
      const v = e.verify;
      const bad =
        v.invalid > 0 ||
        [
          'bad_signature',
          'unknown_key',
          'unsigned_after_signed',
          'key_outside_window',
          'time_out_of_order',
        ].includes(v.problem ?? '');
      return {
        status: bad ? 'failing' : v.signed === 0 ? 'off' : 'in_use',
        summary: bad
          ? `Signature check fails: ${v.problem ?? 'invalid signatures'}.`
          : v.signed === 0
            ? 'No event is signed. Signing is off on this server.'
            : `${v.signed} of ${v.checked} events signed and valid${v.fullySigned ? '' : `, ${v.unsigned} from before signing`}.`,
        figures: [
          { label: 'Signed', value: v.signed },
          { label: 'Unsigned', value: v.unsigned },
          { label: 'Invalid', value: v.invalid },
          { label: 'Every event signed', value: v.fullySigned },
          { label: 'Key ids', value: v.keyIds.join(', ') || null },
        ],
        samples: [],
      };
    },
  },
  'evidence-sealing': {
    id: 'evidence-sealing',
    name: 'Sealing to write-once storage',
    what: 'Optional, and part of Riskbound Enterprise. Every few minutes new events are copied to S3 with Object Lock, where nobody can change or delete them before the retention date. Catches deleted or rewritten events.',
    where: 'ee/src/sealing (Enterprise), ADR 0009',
    read(e) {
      const s = e.seals;
      return {
        status: !s.enabled
          ? 'off'
          : s.findings > 0
            ? 'failing'
            : s.count > 0
              ? 'in_use'
              : 'no_activity',
        summary: !s.enabled
          ? 'Sealing is off on this server. It is part of Riskbound Enterprise.'
          : `${plural(s.count, 'seal')}, sealed through event ${s.sealedThroughSeq ?? 'none'}. ${s.unsealedCount} events wait for the next seal. ${s.findings} problems.`,
        figures: [
          { label: 'Sealing on', value: s.enabled },
          { label: 'Seals', value: s.count },
          { label: 'Sealed through event', value: s.sealedThroughSeq },
          { label: 'Waiting for a seal', value: s.unsealedCount },
          { label: 'Seal problems', value: s.findings },
        ],
        samples: [],
      };
    },
  },
  'result-reporting': {
    id: 'result-reporting',
    name: 'Result reporting',
    what: 'After an allowed or approved action runs, the SDK or gateway reports whether it worked. The report is self-reported by the client.',
    where: 'src/modules/decisions (reportResult), sdk/, gateway/',
    read(e) {
      const total = Object.values(e.results).reduce((n, v) => n + v, 0);
      return {
        status: total > 0 ? 'in_use' : 'no_activity',
        summary: `${plural(total, 'result')} reported in the window: ${e.results.executed ?? 0} worked, ${e.results.failed ?? 0} failed.`,
        figures: Object.entries(e.results).map(([status, n]) => ({
          label: `Result ${status}`,
          value: n,
        })),
        samples: pick(e, 'results'),
      };
    },
  },
  'watch-score': {
    id: 'watch-score',
    name: 'Risk score (Watch)',
    what: 'An explainable score per agent from five parts, each with its inputs. Weights are not calibrated yet. Saved scores keep their inputs.',
    where: 'src/modules/watch/risk-score.ts, ADR 0010',
    read(e) {
      const r = e.riskScores;
      return {
        status: r.saved > 0 ? 'in_use' : 'no_activity',
        summary:
          r.saved > 0
            ? `${plural(r.saved, 'score')} saved for ${plural(r.agents, 'agent')} in the window.`
            : 'No score saved in the window. Scores can be computed live on Watch.',
        figures: [
          { label: 'Scores saved', value: r.saved },
          { label: 'Agents scored', value: r.agents },
        ],
        samples: [],
      };
    },
  },
  'content-screening': {
    id: 'content-screening',
    name: 'Content screening',
    what: 'Reads the text of each action, and any text sent to be screened, for secrets, personal data and wording that tries to take over a model. It reports what it found to the policy, which decides. Fixed patterns, no model: it finds the forms it knows and misses the rest. The text is not kept.',
    where: 'src/modules/screening, ADR 0027',
    read(e) {
      const s = e.screening;
      return {
        status: !s.policyReads ? 'off' : s.screened > 0 ? 'in_use' : 'no_activity',
        summary: s.policyReads
          ? `${plural(s.screened, 'decision')} screened in the window, ${s.withFindings} with a finding. The live policy reads the findings.`
          : `${plural(s.screened, 'decision')} screened in the window, ${s.withFindings} with a finding. No rule in the live policy reads the findings, so they are recorded but change no outcome.`,
        figures: [
          { label: 'Decisions screened', value: s.screened },
          { label: 'With any finding', value: s.withFindings },
          { label: 'With a secret', value: s.secrets },
          { label: 'With personal data', value: s.pii },
          { label: 'With injected wording', value: s.injection },
          { label: 'Live policy reads screening', value: s.policyReads },
        ],
        samples: [],
      };
    },
  },
  'run-traces': {
    id: 'run-traces',
    name: 'Traces of agent runs',
    what: 'Records the steps of an agent run (model calls, retrievals, tool calls) next to the decisions made in it, and seals each closed run with a digest in the evidence log. Steps the gateway records were seen by Riskbound. Steps an agent reports through the SDK are its own account. No prompt or document text is kept unless the tenant turns storing on. Steps are deleted after a retention period, and the seal of each run stays.',
    where: 'src/modules/traces, ADR 0029',
    read(e) {
      const t = e.traces;
      const share = (part: number, whole: number) =>
        whole === 0 ? '0%' : `${Math.round((part / whole) * 100)}%`;
      return {
        status: t.runs + t.steps > 0 ? 'in_use' : 'no_activity',
        summary:
          t.runs + t.steps > 0
            ? `${plural(t.runs, 'run')} and ${plural(t.steps, 'step')} recorded in the window, ${t.sealed} sealed. ${share(t.gatewaySteps, t.steps)} of the steps were recorded by the gateway, the rest reported by agents. ${share(t.decisionsInRuns, e.decisions.total)} of decisions name their run.`
            : 'No run recorded in the window. Traces come from the SDK run() call or from the gateway.',
        figures: [
          { label: 'Runs started', value: t.runs },
          { label: 'Runs sealed', value: t.sealed },
          { label: 'Steps recorded', value: t.steps },
          { label: 'Steps recorded by the gateway', value: t.gatewaySteps },
          { label: 'Steps reported by agents', value: t.steps - t.gatewaySteps },
          { label: 'Decisions that name their run', value: t.decisionsInRuns },
          { label: 'Text of traces is kept', value: t.storesText },
        ],
        samples: [],
      };
    },
  },
  'failure-groups': {
    id: 'failure-groups',
    name: 'Failure groups (Watch)',
    what: 'Failed and blocked actions grouped by kind, cause and tool, so repeated problems stand out. Deterministic grouping, no model.',
    where: 'src/modules/watch/failure-grouper.ts',
    read(e) {
      const failed = e.results.failed ?? 0;
      return {
        status:
          failed + (e.decisions.byOutcome.block ?? 0) > 0 ? 'in_use' : 'no_activity',
        summary: `${plural(failed, 'failed action')} and ${plural(e.decisions.byOutcome.block ?? 0, 'blocked action')} in the window.`,
        figures: [
          { label: 'Failed actions', value: failed },
          { label: 'Blocked actions', value: e.decisions.byOutcome.block ?? 0 },
          ...e.failuresByTool.map((f) => ({
            label: `Failed: ${f.tool}`,
            value: f.count,
          })),
        ],
        samples: pick(e, 'failed_results'),
      };
    },
  },
  gateway: {
    id: 'gateway',
    name: 'MCP gateway',
    what: 'An MCP proxy that checks each tool call before forwarding it, can hide tools not on an allow list, and holds the tool credentials so the agent cannot go around it. How a request arrived is self-reported.',
    where: 'gateway/, ADR 0006',
    read(e) {
      const v = e.decisions.byVia;
      return {
        status: v.gateway > 0 ? 'in_use' : 'no_activity',
        summary: `${v.gateway} decisions arrived through the gateway, ${v.sdk} through an SDK, ${v.direct} directly. Self-reported.`,
        figures: [
          { label: 'Via gateway', value: v.gateway },
          { label: 'Via SDK', value: v.sdk },
          { label: 'Direct or older client', value: v.direct },
        ],
        samples: pick(e, 'gateway'),
      };
    },
  },
};

function firstReason(s: EventSample): unknown {
  const r = s.fields.reasons;
  return Array.isArray(r) ? r[0] : undefined;
}

export function readControl(id: ControlId, e: TenantEvidence): ControlEvidence {
  return { control: id, ...CONTROLS[id].read(e) };
}
