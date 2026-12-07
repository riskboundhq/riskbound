import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { InvalidInputError } from '../../common/errors';
import type { Outcome } from '../../db/schema';
import { toPolicyContext, unavailable, type Assessment } from '../behaviour/profile';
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

export function evaluatePolicy(
  parsed: ParsedPolicySet,
  req: PolicyRequest,
): PolicyResult {
  const forbids = new Set<string>();

  for (const { action, outcome } of ACTIONS) {
    if (outcome === 'dry_run' && !req.dryRunSupported) continue;

    const answer = cedar.isAuthorized({
      principal: { type: 'Agent', id: req.agent },
      action: { type: 'Action', id: action },
      resource: { type: 'Tool', id: req.tool },
      context: req.context,
      policies: { staticPolicies: parsed.policies },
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
  },
): Record<string, CedarValue> {
  return {
    ...toCedarContext(params),
    tool: reserved.tool,
    agent: reserved.agent,
    spent_today_minor: reserved.spentTodayMinor,
    behaviour: toPolicyContext(reserved.behaviour ?? unavailable()),
    screening: toScreeningContext(reserved.screening ?? screen(params)),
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
