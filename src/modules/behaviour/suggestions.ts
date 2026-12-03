// Learning from people (docs/adr/0021). Where a person keeps giving the
// same answer to the same kind of request, suggest a policy change that
// gives that answer without asking. Pure functions: no database, no clock.
//
// A suggestion is never applied on its own. It is Cedar text with the
// evidence behind it; a person tries it in the simulator and saves it as a
// new policy version.

// How many answers a suggestion needs before it is worth making.
const MIN_APPROVED = 20;
const MIN_REJECTED = 5;

export interface ResolvedRequest {
  agent: string;
  tool: string;
  amountMinor: number | null;
  answer: 'approved' | 'rejected';
}

export type SuggestionKind = 'allow_without_asking' | 'block_without_asking';

export interface Suggestion {
  kind: SuggestionKind;
  agent: string;
  tool: string;
  // The amount the rule stops at (allow) or starts at (block).
  amountMinor: number;
  evidence: { approved: number; rejected: number };
  summary: string;
  cedar: string;
}

export function suggest(requests: readonly ResolvedRequest[]): Suggestion[] {
  const groups = new Map<string, ResolvedRequest[]>();
  for (const r of requests) {
    // A rule needs an amount to stop at; without one a suggestion would
    // allow or block every request to the tool.
    if (r.amountMinor === null) continue;
    const key = `${r.agent}\u0000${r.tool}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const out: Suggestion[] = [];
  for (const group of groups.values()) {
    const { agent, tool } = group[0]!;
    const approved = group
      .filter((r) => r.answer === 'approved')
      .map((r) => r.amountMinor!);
    const rejected = group
      .filter((r) => r.answer === 'rejected')
      .map((r) => r.amountMinor!);
    const evidence = { approved: approved.length, rejected: rejected.length };

    if (approved.length >= MIN_APPROVED && rejected.length === 0) {
      const upTo = Math.max(...approved);
      out.push({
        kind: 'allow_without_asking',
        agent,
        tool,
        amountMinor: upTo,
        evidence,
        summary: `${agent}'s ${tool} requests were approved ${approved.length} times out of ${approved.length}, up to ${upTo}. Allow them up to that amount without asking.`,
        cedar: [
          `// Suggested by the behaviour model: approved ${approved.length} of ${approved.length} times.`,
          `@id("learned-allow-${slug(agent)}-${slug(tool)}")`,
          `permit (principal == Agent::${quote(agent)}, action == Action::"act", resource == Tool::${quote(tool)})`,
          `when { context.amount_minor <= ${upTo} };`,
        ].join('\n'),
      });
    } else if (rejected.length >= MIN_REJECTED && approved.length === 0) {
      const from = Math.min(...rejected);
      out.push({
        kind: 'block_without_asking',
        agent,
        tool,
        amountMinor: from,
        evidence,
        summary: `${agent}'s ${tool} requests were rejected ${rejected.length} times out of ${rejected.length}, from ${from} up. Block them without asking.`,
        cedar: [
          `// Suggested by the behaviour model: rejected ${rejected.length} of ${rejected.length} times.`,
          `@id("learned-block-${slug(agent)}-${slug(tool)}")`,
          `forbid (principal == Agent::${quote(agent)}, action, resource == Tool::${quote(tool)})`,
          `when { context.amount_minor >= ${from} };`,
        ].join('\n'),
      });
    }
  }
  return out.sort(
    (a, b) =>
      b.evidence.approved +
      b.evidence.rejected -
      (a.evidence.approved + a.evidence.rejected),
  );
}

// Names come from requests: quoted and escaped, never pasted in, so a name
// with a quote in it cannot change the rule. Cedar strings take JSON's
// escapes.
const quote = (s: string) => JSON.stringify(s);

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
