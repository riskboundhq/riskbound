import { exposureOf, toExposureContext, type Exposure } from '../exposure/exposure';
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

// ---- What a tool sent back (docs/adr/0037).
//
// A result is checked after the tool ran, so the question is not whether
// the action may happen but whether its result may reach the agent. Only
// rules that name `Action::"receive"` are asked. A rule written for
// actions, or for every action, says nothing about results: it was written
// before results were checked, and it reads params a result does not have.
// With no rule against it, a result is delivered.
export const RECEIVE_ACTION = 'receive';
const RESULT_DEFAULT_ID = 'riskbound-result-default';

export interface ResultPolicyResult {
  outcome: 'deliver' | 'withhold';
  // Ids of the forbid rules that withheld it, or why it could not be judged.
  reasons: string[];
  // How many of the organisation's rules speak about results.
  rules: number;
}

const resultRules = new WeakMap<ParsedPolicySet, ParsedPolicySet | null>();

// The rules of a policy set that name the receive action, with the default
// that delivers. Null when a rule could not be read, which withholds.
function resultPolicySet(parsed: ParsedPolicySet): ParsedPolicySet | null {
  const known = resultRules.get(parsed);
  if (known !== undefined) return known;
  const policies: Record<string, string> = {};
  let readable = true;
  for (const [id, text] of Object.entries(parsed.policies)) {
    const json = cedar.policyToJson(text);
    if (json.type === 'failure') {
      readable = false;
      break;
    }
    const scope = json.json.action as
      | { op: 'All' }
      | { op: '=='; entity: { type: string; id: string } }
      | {
          op: 'in';
          entity?: { type: string; id: string };
          entities?: { type: string; id: string }[];
        };
    const named =
      scope.op === '=='
        ? [scope.entity]
        : scope.op === 'in'
          ? (scope.entities ?? (scope.entity ? [scope.entity] : []))
          : [];
    if (named.some((e) => e.type === 'Action' && e.id === RECEIVE_ACTION)) {
      policies[id] = text;
    }
  }
  const set = readable
    ? {
        policies: {
          ...policies,
          [RESULT_DEFAULT_ID]: `permit(principal, action == Action::"${RECEIVE_ACTION}", resource);`,
        },
      }
    : null;
  resultRules.set(parsed, set);
  return set;
}

export function evaluateResultPolicy(
  parsed: ParsedPolicySet,
  req: { agent: string; tool: string; context: Record<string, CedarValue> },
): ResultPolicyResult {
  const set = resultPolicySet(parsed);
  if (!set) return { outcome: 'withhold', reasons: ['policy_error'], rules: 0 };
  const rules = Object.keys(set.policies).length - 1;
  const answer = authorize(set, {
    principal: { type: 'Agent', id: req.agent },
    action: { type: 'Action', id: RECEIVE_ACTION },
    resource: { type: 'Tool', id: req.tool },
    context: req.context,
    entities: [],
  });
  // As for an action: a rule that errors is skipped by Cedar, and a skipped
  // forbid would let a result through, so any error withholds.
  if (answer.type === 'failure' || answer.response.diagnostics.errors.length > 0) {
    return { outcome: 'withhold', reasons: ['policy_error'], rules };
  }
  const { decision, diagnostics } = answer.response;
  if (decision === 'allow') return { outcome: 'deliver', reasons: [], rules };
  return {
    outcome: 'withhold',
    reasons: diagnostics.reason.length > 0 ? diagnostics.reason : ['policy_error'],
    rules,
  };
}

// What a rule about results sees: the tool, the agent and what screening
// found in the result, as `context.screening`, in the same shape as for an
// action. No params: the action was decided already.
export function buildResultContext(reserved: {
  tool: string;
  agent: string;
  screening: Screening;
}): Record<string, CedarValue> {
  return {
    tool: reserved.tool,
    agent: reserved.agent,
    screening: toScreeningContext(reserved.screening),
  };
}

// What the policy reads as context.passport (docs/adr/0041). The passport
// service fills it for an action that came with a checked passport.
export interface PassportContext {
  [key: string]: string | number | boolean;
  present: boolean;
  org: string;
  agent: string;
  key_bound: boolean;
  attack_test_run: boolean;
  attack_test_holds: boolean;
  attack_test_current: boolean;
  attack_test_age_days: number;
  decisions_30d: number;
  blocked_30d: number;
}

// An action of the organisation's own agent: no passport.
export const NO_PASSPORT: PassportContext = {
  present: false,
  org: '',
  agent: '',
  key_bound: false,
  attack_test_run: false,
  attack_test_holds: false,
  attack_test_current: false,
  attack_test_age_days: 0,
  decisions_30d: 0,
  blocked_30d: 0,
};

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
    // The passport an outside agent was admitted on (docs/adr/0041).
    // Without one, the context says there is none.
    passport?: PassportContext;
    // What the action exposes (docs/adr/0047). Without one, it is read
    // from the tool's name, as a real decision would with nothing stated.
    exposure?: Exposure;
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
    passport: reserved.passport ?? NO_PASSPORT,
    exposure: toExposureContext(reserved.exposure ?? exposureOf(reserved.tool)),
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
