import { sha256 } from '../../common/hash';
import { CONTROL_REASONS, ERROR_REASONS } from './risk-score';

export const FAILURE_GROUPER = Symbol('FAILURE_GROUPER');

// One action that did not go as asked.
// blocked: Riskbound refused it. failed: it ran and reported an error.
// rejected: a person said no. expired: nobody answered in time.
export type FailureKind = 'blocked' | 'failed' | 'rejected' | 'expired';

export interface FailureRecord {
  decisionId: string;
  agent: string;
  tool: string;
  kind: FailureKind;
  reasons: string[];
  // The error text the action reported, for failed ones.
  detail: string | null;
  at: Date;
}

export interface FailureGroup {
  // Stable for the same kind, cause and tool, so a group can be linked to.
  id: string;
  kind: FailureKind;
  // A short machine key, such as "policy:refund-hard-cap" or "error:TypeError".
  cause: string;
  // The same, in words.
  label: string;
  tool: string;
  count: number;
  agents: string[];
  firstAt: string;
  lastAt: string;
  // Up to five of the newest decisions in the group.
  sampleDecisionIds: string[];
  sampleDetail: string | null;
  // Which grouper made it.
  grouper: string;
}

// A port. The first implementation is deterministic: it groups on the
// policy rule, the error class and the tool. A model-based grouper (Bedrock
// is the plan) can be another implementation, and must return the same
// shape. See docs/adr/0010.
export interface FailureGrouper {
  readonly name: string;
  group(records: FailureRecord[]): Promise<FailureGroup[]>;
}

const SAMPLES = 5;

export class DeterministicFailureGrouper implements FailureGrouper {
  readonly name = 'deterministic';

  async group(records: FailureRecord[]): Promise<FailureGroup[]> {
    const groups = new Map<string, FailureGroup & { newest: number }>();
    // Newest first, so samples are the newest.
    const sorted = [...records].sort((a, b) => b.at.getTime() - a.at.getTime());
    for (const r of sorted) {
      const { cause, label } = causeOf(r);
      const key = `${r.kind}|${cause}|${r.tool}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          id: sha256(key).slice(0, 16),
          kind: r.kind,
          cause,
          label,
          tool: r.tool,
          count: 0,
          agents: [],
          firstAt: r.at.toISOString(),
          lastAt: r.at.toISOString(),
          sampleDecisionIds: [],
          sampleDetail: r.detail,
          grouper: this.name,
          newest: r.at.getTime(),
        };
        groups.set(key, g);
      }
      g.count += 1;
      if (!g.agents.includes(r.agent)) g.agents.push(r.agent);
      g.firstAt = r.at.toISOString();
      if (g.sampleDecisionIds.length < SAMPLES) g.sampleDecisionIds.push(r.decisionId);
    }
    return [...groups.values()]
      .sort((a, b) => b.count - a.count || b.newest - a.newest)
      .map(({ newest: _newest, ...g }) => ({ ...g, agents: g.agents.sort() }));
  }
}

function causeOf(r: FailureRecord): { cause: string; label: string } {
  switch (r.kind) {
    case 'rejected':
      return { cause: 'approval:rejected', label: 'A person said no' };
    case 'expired':
      return { cause: 'approval:expired', label: 'Nobody answered the approval in time' };
    case 'failed': {
      const cls = errorClass(r.detail);
      return { cause: `error:${cls}`, label: `The action failed: ${cls}` };
    }
    case 'blocked': {
      const reasons = [...new Set(r.reasons)].sort();
      if (reasons.length === 0) return { cause: 'policy:unknown', label: 'Blocked' };
      const kind = reasons.every((x) => ERROR_REASONS.has(x))
        ? 'system'
        : reasons.every((x) => CONTROL_REASONS.has(x))
          ? 'control'
          : 'policy';
      const joined = reasons.join('+');
      const label =
        kind === 'system'
          ? `Riskbound failed closed: ${joined}`
          : kind === 'control'
            ? `Stopped by a limit or stop control: ${joined}`
            : reasons[0] === 'no_matching_policy' && reasons.length === 1
              ? 'No rule allows it'
              : `Blocked by rule ${joined}`;
      return { cause: `${kind}:${joined}`, label };
    }
  }
}

// A short, stable name for an error message, so the same error with
// different ids or numbers lands in one group. A named error type wins
// ("TypeError: x" becomes "TypeError"; "ECONNRESET ..." becomes
// "ECONNRESET"). Otherwise the first line, with ids, numbers and quoted
// text replaced.
export function errorClass(detail: string | null): string {
  if (!detail || !detail.trim()) return 'no detail';
  const first = detail.trim().split('\n')[0]!.trim();
  const named =
    /^([A-Z][A-Za-z0-9]*(?:Error|Exception))\b/.exec(first) ??
    /^(E[A-Z0-9_]{2,})\b/.exec(first);
  if (named) return named[1]!;
  return first
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
    .replace(/"[^"]*"|'[^']*'/g, '<text>')
    .replace(/0x[0-9a-f]+/g, '<n>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
}
