// What the live policy lets one tool do with money, read from the Cedar
// text. Pure. This is text matching, not Cedar analysis, so it reads the
// common shapes only, and when a rule is unclear it assumes the riskier
// reading: a permit with no clear amount bound counts as "any amount", and
// a forbid with extra conditions does not count as a hard cap. See
// docs/adr/0014.

export interface ToolPolicyLimits {
  tool: string;
  // Runs with no person. upToMinor is the permit's own bound, before any
  // hard cap; null means no amount bound was found.
  autoAllow: { allowed: boolean; upToMinor: number | null };
  // Runs once a person approves.
  approval: { allowed: boolean; upToMinor: number | null };
  // The largest amount any rule lets through, from a plain forbid on the
  // amount. Null when there is none.
  hardCapMinor: number | null;
  // Ids of the live rules that name this tool or every tool.
  rules: string[];
}

interface ParsedRule {
  id: string;
  effect: 'permit' | 'forbid';
  // Null means every agent.
  principals: string[] | null;
  // Null means every action.
  actions: string[] | null;
  // Null means every tool.
  tools: string[] | null;
  upper: number | null;
  lower: number | null;
  // True when the condition is only one amount comparison.
  onlyAmount: boolean;
  hasOr: boolean;
  hasUnless: boolean;
}

const AMOUNT = /context\.amount_minor\s*(<=|<|>=|>)\s*(\d+)/g;

function parseRule(id: string, text: string): ParsedRule | null {
  const effect = /\b(permit|forbid)\s*\(/.exec(text)?.[1] as
    'permit' | 'forbid' | undefined;
  if (!effect) return null;
  const scopeStart = text.indexOf('(', text.indexOf(effect));
  const scopeEnd = text.indexOf(')', scopeStart);
  const scope = text.slice(scopeStart + 1, scopeEnd);
  const body = text.slice(scopeEnd + 1);

  const principalPart = scope.split(',')[0] ?? '';
  const principalNames = [...principalPart.matchAll(/Agent::"([^"]+)"/g)].map(
    (m) => m[1]!,
  );
  const actionPart = scope.split(',')[1] ?? '';
  const actionNames = [...actionPart.matchAll(/Action::"([^"]+)"/g)].map((m) => m[1]!);
  const toolNames = [...scope.matchAll(/Tool::"([^"]+)"/g)].map((m) => m[1]!);

  let upper: number | null = null;
  let lower: number | null = null;
  let comparisons = 0;
  for (const m of body.matchAll(AMOUNT)) {
    comparisons += 1;
    const n = Number(m[2]);
    if (m[1] === '<=') upper = Math.min(upper ?? n, n);
    if (m[1] === '<') upper = Math.min(upper ?? n - 1, n - 1);
    if (m[1] === '>') lower = Math.max(lower ?? n, n);
    if (m[1] === '>=') lower = Math.max(lower ?? n - 1, n - 1);
  }
  const whenBody = /when\s*\{([\s\S]*?)\}/.exec(body)?.[1]?.trim() ?? '';
  const onlyAmount =
    comparisons === 1 &&
    /^context\.amount_minor\s*(<=|<|>=|>)\s*\d+$/.test(whenBody) &&
    !/\bunless\b/.test(body);
  return {
    id,
    effect,
    principals: principalNames.length > 0 ? principalNames : null,
    actions: actionNames.length > 0 ? actionNames : null,
    tools: toolNames.length > 0 ? toolNames : null,
    upper,
    lower,
    onlyAmount,
    hasOr: /\|\|/.test(body),
    hasUnless: /\bunless\b/.test(body),
  };
}

const applies = (r: ParsedRule, tool: string, action: string) =>
  (r.tools === null || r.tools.includes(tool)) &&
  (r.actions === null || r.actions.includes(action));

// The highest amount a set of permits lets through. Null when any of them
// has no clear upper bound.
function permitCeiling(rules: ParsedRule[]): number | null {
  let ceiling = 0;
  for (const r of rules) {
    if (r.upper === null || r.hasOr) return null;
    ceiling = Math.max(ceiling, r.upper);
  }
  return ceiling;
}

// For one tool, and for one agent when `agent` is given: a rule written for
// another agent does not count. A principal scope this cannot read (a group,
// say) counts for every agent.
export function toolLimits(
  policies: Record<string, string> | null,
  tool: string,
  agent?: string,
): ToolPolicyLimits {
  const rules = Object.entries(policies ?? {})
    .map(([id, text]) => parseRule(id, text))
    .filter((r): r is ParsedRule => r !== null);
  const named = rules.filter(
    (r) =>
      (r.tools === null || r.tools.includes(tool)) &&
      (agent === undefined || r.principals === null || r.principals.includes(agent)),
  );

  const act = named.filter((r) => r.effect === 'permit' && applies(r, tool, 'act'));
  const ask = named.filter(
    (r) => r.effect === 'permit' && applies(r, tool, 'act_with_approval'),
  );
  // Only a plain forbid on the amount, for every action, counts as a cap.
  const caps = named.filter(
    (r) =>
      r.effect === 'forbid' && r.actions === null && r.onlyAmount && r.lower !== null,
  );
  const hardCapMinor =
    caps.length > 0 ? Math.min(...caps.map((r) => r.lower as number)) : null;
  return {
    tool,
    autoAllow: {
      allowed: act.length > 0,
      upToMinor: act.length > 0 ? permitCeiling(act) : null,
    },
    approval: {
      allowed: ask.length > 0,
      upToMinor: ask.length > 0 ? permitCeiling(ask) : null,
    },
    hardCapMinor,
    rules: named.map((r) => r.id).sort(),
  };
}

// The most one action can move with no person, after the hard cap. Null
// means no limit was found. Zero means nothing runs without a person.
export function perActionWithoutPerson(l: ToolPolicyLimits): number | null {
  if (!l.autoAllow.allowed) return 0;
  return minOf(l.autoAllow.upToMinor, l.hardCapMinor);
}

// The most one action can move at all, with a person's approval if needed.
export function perActionAtMost(l: ToolPolicyLimits): number | null {
  if (!l.autoAllow.allowed && !l.approval.allowed) return 0;
  const bounds = [
    l.autoAllow.allowed ? l.autoAllow.upToMinor : 0,
    l.approval.allowed ? l.approval.upToMinor : 0,
  ];
  const permitted = bounds.includes(null) ? null : Math.max(...(bounds as number[]));
  return minOf(permitted, l.hardCapMinor);
}

function minOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}
