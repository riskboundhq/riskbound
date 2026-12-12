export type Outcome = 'allow' | 'ask_human' | 'dry_run' | 'block';

export type DecisionStatus =
  | 'allowed'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'dry_run'
  | 'blocked'
  | 'executed'
  | 'failed';

// What the backend returns for a decision.
export interface Decision {
  id: string;
  outcome: Outcome;
  status: DecisionStatus;
  reasons: string[];
  agent: string;
  tool: string;
  policyVersion: number | null;
  approval: { id: string; status: string; expiresAt: string } | null;
  createdAt: string;
}

// closed: if Riskbound cannot be reached, the action does not run. The default.
// open: if Riskbound cannot be reached, the action runs unchecked.
export type FailMode = 'closed' | 'open';

export type ReportResultMode = 'await' | 'background';

export type Via = 'sdk' | 'gateway';

export interface RiskboundOptions {
  apiKey: string;
  baseUrl: string;
  // How long to wait for the backend before treating it as unreachable.
  timeoutMs?: number;
  failMode?: FailMode;
  approval?: {
    // How often to check whether a person has answered.
    pollIntervalMs?: number;
    // How long to wait for an answer before giving up. The action does not run.
    timeoutMs?: number;
  };
  // When to send the result report after an action runs.
  // await (default): the guard returns once the report is sent.
  // background: the guard returns as soon as the action does, and the report
  // is sent after. A failed report still goes to onError. Use it when the
  // caller is waiting, and make sure the process lives long enough to send it.
  reportResult?: ReportResultMode;
  // Called when something goes wrong that the SDK chose not to throw, such
  // as a failed result report after the action already ran.
  onError?: (error: unknown) => void;
  // How requests are labelled for the risk score. The gateway sets
  // 'gateway'; agent code leaves it unset and gets 'sdk'. Riskbound blocks
  // 'gateway' from any key that is not a gateway key (ADR 0012).
  via?: Via;
  // For tests.
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

// What an action reaches outside the organisation if it runs: a customer
// reads it, anyone can see it, it moves or commits money, or it sends data
// out.
export type Exposure = 'customer' | 'public' | 'money' | 'data';

export interface GuardOptions {
  // The registered name of the agent that is acting.
  agent: string;
  failMode?: FailMode;
  // What this tool exposes, when you know: `['customer']` for a reply a
  // customer reads, `['public']` for a post. A policy reads it as
  // `context.exposure`. Left out, Riskbound reads it from the tool's name,
  // which is a guess. An empty list says the tool exposes nothing.
  exposes?: Exposure[];
  // For the side that admits an outside agent: the passport the action
  // came on, and where it was shown. Riskbound checks it again before the
  // policy reads it, and blocks the action if it does not check out. A
  // function is read at each call, for a passport that is renewed.
  passport?: PassportRef | (() => PassportRef | undefined);
}

export interface CallOptions<D> {
  // Runs the action without side effects. Without it, policy never offers
  // a dry run for this call.
  dryRun?: () => Promise<D> | D;
  // Send the same key again to get the same answer instead of a new decision.
  idempotencyKey?: string;
  // Extra text to screen with the action, by name: a model's input or
  // output, say. Riskbound reads it for secrets, personal data and
  // injected instructions, and tells the policy what it found. The text is
  // never stored. Names are lower case, such as `input` or `output`.
  screen?: Record<string, string>;
  // Names the run this decision belongs to, and the step of it when one is
  // recorded elsewhere, such as by another client. The run is what a run
  // budget and a run stop go by. `run.guard` does this for you.
  trace?: { runId: string; stepId?: string };
}

export type GuardResult<T, D> =
  // The action ran. `outcome` says whether it needed a person first.
  | { ran: true; outcome: 'allow' | 'ask_human'; decisionId: string; value: T }
  // Policy asked for a dry run, so only the dry-run handler ran.
  | { ran: false; outcome: 'dry_run'; decisionId: string; value: D }
  // Riskbound was unreachable and this guard is set to fail open.
  | { ran: true; outcome: 'fail_open'; decisionId: null; value: T };

// ---- What a tool sent back.

export interface ResultCheckInput {
  // The registered name of the agent the result is for.
  agent: string;
  tool: string;
  // The decision that allowed the call, when there was one.
  decisionId?: string;
  // What the tool sent back, by name: up to 8 texts of 50,000 characters.
  // Read and hashed by Riskbound, never stored.
  text: Record<string, string>;
  // Set when the result was longer than what is sent here.
  truncated?: boolean;
}

export interface ResultCheck {
  // deliver: the result may go to the agent. withhold: it must not.
  outcome: 'deliver' | 'withhold';
  // The rules that withheld it, or why it could not be judged.
  reasons: string[];
  // What was found, as codes and places. Never the text.
  findings: { code: string; where: string; count: number }[];
  // Whether the check is in the evidence log.
  recorded: boolean;
}

// ---- The tools an agent is offered.

export interface ToolsReport {
  // The registered name of the agent the tools are offered to.
  agent: string;
  // The tool server's own name.
  server: string;
  tools: {
    name: string;
    // SHA-256 of the tool's definition, as 64 hex characters.
    hash: string;
    // Read by Riskbound for wording that tries to steer a model, and never
    // stored.
    description?: string;
  }[];
}

export interface ToolsStanding {
  // True when the organisation accepts approved tools only.
  approvedOnly: boolean;
  // approved: as a person approved it. new: never approved. changed:
  // approved once, and different now.
  tools: { name: string; status: 'approved' | 'new' | 'changed' }[];
}

// ---- Passports: a signed statement about an agent, to show another
// organisation on the same Riskbound server.

export interface PassportRef {
  // The passport as it was handed over. It starts with "rbp1.".
  token: string;
  // Where it was shown. A passport made for another place is refused.
  audience?: string;
}

export interface PassportRequest {
  // The registered name of the agent the passport is for.
  agent: string;
  // Where it will be shown: the address of the other side's gateway, say.
  audience: string;
  // How long it lasts. 15 by default, 60 at most.
  minutes?: number;
}

// What a passport states. Facts Riskbound held when it signed, none of
// them a promise about what the agent will do.
export interface PassportStatement {
  kind: string;
  id: string;
  issuedAt: string;
  expiresAt: string;
  audience: string;
  // `name` is what the organisation calls itself. Nobody checked it.
  org: { id: string; name: string };
  agent: { name: string; title: string; registeredAt: string };
  // Whether it was asked for with a key that acts for this agent only.
  keyBound: boolean;
  policy: { version: number; liveSince: string | null } | null;
  controls: { boundKeysOnly: boolean; approvedToolsOnly: boolean; peopleOnly: boolean };
  attackTest: {
    pack: string;
    ranAt: string;
    policyVersion: number | null;
    passed: number;
    failed: number;
    notRun: number;
    holds: boolean;
    current: boolean;
  } | null;
  record: {
    days: number;
    decisions: number;
    allowed: number;
    held: number;
    blocked: number;
  };
}

export interface IssuedPassport {
  // Hand this to the other side, as a Bearer token to its gateway.
  passport: string;
  expiresAt: string;
  statement: PassportStatement;
}

export interface PassportCheck {
  admitted: boolean;
  // Why not, as a code: expired, wrong_audience, bad_signature,
  // holder_stopped, not_admitting, org_not_listed, requirements_not_met
  // and others.
  reason: string | null;
  // With requirements_not_met: the names of the rules of your organisation
  // the passport did not meet.
  unmet?: string[];
  // What the passport says. Null when it could not be read. When the
  // signature failed, do not believe it.
  passport: PassportStatement | null;
}

// ---- Traces: the steps of one agent run.

export type StepKind = 'model' | 'retrieval' | 'tool' | 'guardrail' | 'agent' | 'other';

export interface RunOptions {
  // The registered name of the agent that is acting.
  agent: string;
  // A short label for the run, such as a ticket number. Do not put customer
  // data in it: it is stored as written.
  name?: string;
  // An id to use for the run, as a UUID. Made up when left out.
  id?: string;
  // What happens to the texts given to `io`.
  // none (default): hashed here. The text never leaves your process.
  // screen: also sent to Riskbound, which reads it for secrets, personal
  //   data and injected wording, records what it found, and drops it.
  // store: also kept by Riskbound for a reviewer to read, if your
  //   organisation has turned storing on. Otherwise it is screened and
  //   dropped. A text with a secret in it is never kept.
  content?: 'none' | 'screen' | 'store';
}

// What a step may say about itself. Anything else is dropped by Riskbound.
export interface StepAttributes {
  model?: string;
  provider?: string;
  input_tokens?: number;
  output_tokens?: number;
  doc_count?: number;
  tool?: string;
  error_type?: string;
}

// Passed to the function a step runs.
export interface StepHandle {
  // The step's id, 16 hex characters.
  readonly id: string;
  set(attributes: StepAttributes): void;
  // Texts the step read or wrote, by name. Each is hashed here, in your
  // process. Unless the run's `content` says otherwise, only its name,
  // length and SHA-256 are sent, and the text never leaves.
  io(texts: Record<string, string>): void;
  // A step inside this one.
  step<T>(
    kind: StepKind,
    name: string,
    fn: (step: StepHandle) => Promise<T> | T,
  ): Promise<T>;
}
