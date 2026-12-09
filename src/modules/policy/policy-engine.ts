import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { InvalidInputError } from '../../common/errors';
import type { Outcome, RunSeen } from '../../db/schema';
import { toPolicyContext, unavailable, type Assessment } from '../behaviour/profile';
import { toRunContext } from '../limits/run';
import { screen, toScreeningContext, type Screening } from '../screening/screening';

// Pure policy logic: no database, no clock, no network. See docs/adr/0002.

// Asked in this order. The first action Cedar permits sets the outcome.
// If none is permitted, the outcome is block.
const ACTIONS: ReadonlyArray<{ action: string; outcome: Outcome }> = [
  { action: 'act', outcome: 'allow' },
  { action: 'act_with_approval', outcome: 'ask_human' },
  { action: 'dry_run', outcome: 'dry_run' },
];

export type CedarValue =
  string | number | boolean | CedarValue[] | { [key: string]: CedarValue };

export interface ParsedPolicySet {
  // Policy id to Cedar text. Ids come from each policy's @id annotation.
  policies: Record<string, string>;
}

export interface PolicyRequest {
  agent: string;
  tool: string;
  context: Record<string, CedarValue>;
  // False when the caller has no dry-run handler, so dry_run is never offered.
  dryRunSupported: boolean;
}

export interface PolicyResult {
  outcome: Outcome;
  // Ids of the policies that determined the outcome.
  reasons: string[];
}

export class PolicyParseError extends InvalidInputError {
  constructor(details: string[]) {
    super(`Policy does not parse: ${details.join('; ')}`);
  }
}

// Splits a policy set into named policies and checks that it parses.
// Called before a policy can be stored, so a broken one never goes live.
export function parsePolicySet(source: string): ParsedPolicySet {
  const parts = cedar.policySetTextToParts(source);
  if (parts.type === 'failure') {
    throw new PolicyParseError(parts.errors.map((e) => withLine(source, e)));
  }
  if (parts.policy_templates.length > 0) {
    throw new PolicyParseError(['policy templates are not supported yet']);
  }
  if (parts.policies.length === 0) {
    throw new PolicyParseError(['the policy set is empty']);
  }

  const policies: Record<string, string> = {};
  parts.policies.forEach((text, i) => {
    const id = /@id\(\s*"([^"]+)"\s*\)/.exec(text)?.[1] ?? `policy-${i + 1}`;
    if (policies[id]) throw new PolicyParseError([`duplicate policy id "${id}"`]);
    policies[id] = text;
  });

  const check = cedar.checkParsePolicySet({ staticPolicies: policies });
  if (check.type === 'failure') {
    throw new PolicyParseError(check.errors.map((e) => e.message));
  }
  return { policies };
}

// Adds the line number to a parse error, so an editor can point at it.
function withLine(
  source: string,
  error: { message: string; sourceLocations?: Array<{ start: number }> },
): string {
  const start = error.sourceLocations?.[0]?.start;
  if (start === undefined) return error.message;
  const line = source.slice(0, start).split('\n').length;
  return `line ${line}: ${error.message}`;
}

// Cedar keeps a parsed policy set under a name, so a decision does not parse
// the policy text again each time it asks (parsing is nearly all of the cost:
// docs/benchmark.md). Cedar never drops a set it has kept, so the names are a
// fixed pool of slots, and the set used longest ago gives up its slot.
const PREPARSED_SLOTS = 256;
const preparsed = new Map<ParsedPolicySet, string>();

// The name this policy set is kept under, parsing it first if it has none.
// Null when Cedar will not keep it, and the caller parses on each call.
function preparsedId(parsed: ParsedPolicySet): string | null {
  const known = preparsed.get(parsed);
  if (known !== undefined) {
    // Moves it to the end, so the first entry is the one used longest ago.
    preparsed.delete(parsed);
    preparsed.set(parsed, known);
    return known;
  }

  let id = `slot-${preparsed.size}`;
  if (preparsed.size >= PREPARSED_SLOTS) {
    const [oldest, slot] = preparsed.entries().next().value as [ParsedPolicySet, string];
    preparsed.delete(oldest);
    id = slot;
  }
  // Keeping a set under a name that is in use replaces the one that was there.
  const kept = cedar.preparsePolicySet(id, { staticPolicies: parsed.policies });
  if (kept.type === 'failure') return null;
  preparsed.set(parsed, id);
  return id;
}

// For tests: how many policy sets are kept parsed.
export function preparsedCount(): number {
  return preparsed.size;
}

function authorize(
  parsed: ParsedPolicySet,
  call: Omit<cedar.AuthorizationCall, 'policies'>,
): cedar.AuthorizationAnswer {
  const id = preparsedId(parsed);
  if (id !== null) {
    const answer = cedar.statefulIsAuthorized({ ...call, preparsedPolicySetId: id });
    if (answer.type === 'success') return answer;
    // Ask the slow way. If that works, the kept set was the trouble, so
    // forget its name and it is parsed again next time. If it fails as well,
    // the request was the trouble and the kept set stays.
    const slow = cedar.isAuthorized({
      ...call,
      policies: { staticPolicies: parsed.policies },
    });
    if (slow.type === 'success') preparsed.delete(parsed);
    return slow;
  }
  return cedar.isAuthorized({ ...call, policies: { staticPolicies: parsed.policies } });
}

export function evaluatePolicy(
  parsed: ParsedPolicySet,
  req: PolicyRequest,
): PolicyResult {
  const forbids = new Set<string>();

  for (const { action, outcome } of ACTIONS) {
    if (outcome === 'dry_run' && !req.dryRunSupported) continue;

    const answer = authorize(parsed, {
      principal: { type: 'Agent', id: req.agent },
      action: { type: 'Action', id: action },
      resource: { type: 'Tool', id: req.tool },
      context: req.context,
      entities: [],
    });

    // Cedar skips a policy that errors while it is evaluated. A skipped
    // forbid would let an action through, so any error blocks.
    if (answer.type === 'failure' || answer.response.diagnostics.errors.length > 0) {
      return { outcome: 'block', reasons: ['policy_error'] };
    }

    const { decision, diagnostics } = answer.response;
    if (decision === 'allow') return { outcome, reasons: diagnostics.reason };
    // A deny with reasons means a forbid policy matched.
    diagnostics.reason.forEach((id) => forbids.add(id));
  }

  return {
    outcome: 'block',
    reasons: forbids.size > 0 ? [...forbids] : ['no_matching_policy'],
  };
}

// The context a policy sees: the request params, then the keys Riskbound
// sets itself. Reserved keys go last so request params cannot overwrite
// them. The decision pipeline and the simulator both use this, so a
// simulation sees exactly what a real decision would.
export function buildPolicyContext(
  params: Record<string, unknown>,
  reserved: {
    tool: string;
    agent: string;
    spentTodayMinor: number;
    // What the behaviour model says about this action (docs/adr/0021).
    // Without one, the context says the model was not available.
    behaviour?: Assessment;
    // What content screening found in this action (docs/adr/0027). Without
    // one, the params are screened here, so a simulation sees what a real
    // decision would.
    screening?: Screening;
    // What the run had used before this action (docs/adr/0033). Without
    // one, the context says the action is in no known run.
    run?: RunSeen | null;
  },
): Record<string, CedarValue> {
  return {
    ...toCedarContext(params),
    tool: reserved.tool,
    agent: reserved.agent,
    spent_today_minor: reserved.spentTodayMinor,
    behaviour: toPolicyContext(reserved.behaviour ?? unavailable()),
    screening: toScreeningContext(reserved.screening ?? screen(params)),
    run: toRunContext(reserved.run),
  };
}

// Converts request params into values Cedar accepts. Cedar has no floats and
// no null, so amounts must be whole numbers in minor units.
export function toCedarContext(
  params: Record<string, unknown>,
): Record<string, CedarValue> {
  const out: Record<string, CedarValue> = {};
  for (const [key, value] of Object.entries(params)) {
    const converted = toCedarValue(value, key);
    if (converted !== undefined) out[key] = converted;
  }
  return out;
}

function toCedarValue(value: unknown, path: string): CedarValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new InvalidInputError(
        `params.${path} must be a whole number. Send amounts in minor units, such as cents.`,
      );
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item, i) => toCedarValue(item, `${path}[${i}]`))
      .filter((item): item is CedarValue => item !== undefined);
  }
  if (typeof value === 'object') {
    return toCedarContext(value as Record<string, unknown>);
  }
  throw new InvalidInputError(`params.${path} has an unsupported type`);
}
