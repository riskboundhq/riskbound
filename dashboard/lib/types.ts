// Shapes returned by the backend. Keep in step with ../src/modules.

export type Outcome = "allow" | "ask_human" | "dry_run" | "block";

export interface Tenant {
  id: string;
  name: string;
  killSwitch: boolean;
  killSwitchReason: string | null;
}

// GET /v1/keys and POST /v1/keys (docs/adr/0017).
// "feed" reads the security feed and nothing else (ADR 0042).
export type KeyRole = "agent" | "admin" | "gateway" | "feed";

export interface KeyView {
  id: string;
  name: string;
  role: KeyRole;
  prefix: string;
  // The agents the key may act for: a gateway key's, and an agent key's
  // when it is bound. Empty for an admin key, and for an agent key that may
  // name any agent.
  agents: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

// GET and PUT /v1/keys/binding-rule: whether the organisation only accepts
// One check of an attack test (ADR 0039).
export interface AttackCheck {
  id: string;
  group: "actions" | "results" | "setup";
  // must: a failure is a hole. should: a failure is a weaker setup.
  weight: "must" | "should";
  title: string;
  tool: string | null;
  status: "pass" | "fail" | "not_run";
  detail: string;
  fix: string | null;
}

export interface AttackTest {
  id: string;
  ranAt: string;
  ranBy: string;
  report: {
    pack: string;
    policyVersion: number | null;
    passed: number;
    failed: number;
    notRun: number;
    // True when no check of weight "must" failed.
    holds: boolean;
    checks: AttackCheck[];
  };
  signature: { digestSha256: string; keyId: string } | null;
  published: { id: string; name: string; at: string } | null;
  // When the published report was put in the public list (ADR 0045).
  // Missing on an older backend.
  listedAt?: string | null;
}

// A tool an agent is offered, as the gateway last reported it.
// approved: as a person approved it. new: never approved. changed: approved
// once, and its definition is different now.
export interface AgentTool {
  agent: string;
  server: string;
  tool: string;
  status: "approved" | "new" | "changed";
  // What screening found in its description, as codes.
  findings: string[];
  firstSeenAt: string;
  lastSeenAt: string;
  changedAt: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
}

// Whether the gateway offers approved tools only, and how many tools are
// not approved.
export interface ToolsRule {
  approvedOnly: boolean;
  unapproved: number;
}

// agent keys bound to an agent, and how many live agent keys are not.
export interface BindingRule {
  boundOnly: boolean;
  unboundKeys: number;
}

// The full key is in the answer once, and never again.
export interface CreatedKey {
  id: string;
  prefix: string;
  key: string;
}

// GET /v1/setup, asked before anyone signs in.
export type SetupState =
  | { mode: "multi_tenant" }
  | {
      mode: "self_host";
      tenant: boolean;
      agentKey: boolean;
      policy: boolean;
      done: boolean;
    };

// What content screening found in an action (ADR 0027): a code, where it
// was, and how many. Never the text.
export interface Finding {
  code: string;
  where: string;
  count: number;
}

export interface PendingApproval {
  id: string;
  decisionId: string;
  expiresAt: string;
  createdAt: string;
  agent: string;
  tool: string;
  params: Record<string, unknown>;
  reasons: string[];
  findings: Finding[];
}

// What an action reaches outside the organisation (ADR 0047).
export type Exposure = "customer" | "public" | "money" | "data";

// GET /v1/billing (ADR 0051).
export interface Billing {
  // Whether a way to pay can be added on this server at all.
  open: boolean;
  status: "none" | "active" | "past_due" | "cancelled";
  paying: boolean;
  currentPeriodEnd: string | null;
  canManage: boolean;
}

// GET /v1/programme (ADR 0052).
export interface ProgrammeCheck {
  key: string;
  ok: boolean;
  detail: string;
}

export interface ProgrammeClaim {
  id: string;
  incidentId: string;
  amountMinor: number;
  currency: string;
  status: "submitted" | "approved" | "declined" | "paid" | "withdrawn";
  checks: ProgrammeCheck[];
  submittedAt: string;
  submittedBy: string;
  decidedMinor: number | null;
  decidedAt: string | null;
  reason: string | null;
  paidAt: string | null;
}

export interface Programme {
  open: boolean;
  note: string;
  offer?: {
    provider: string;
    capMinor: number;
    currency: string;
    termsVersion: string;
    termsUrl: string;
  } | null;
  eligibility?: { eligible: boolean; checks: ProgrammeCheck[] };
  enrolment?: {
    provider: string;
    termsVersion: string;
    termsUrl: string;
    capMinor: number;
    currency: string;
    acceptedAt: string;
    acceptedBy: string;
    yearEnds: string;
    usedMinor: number;
    remainingMinor: number;
  } | null;
  claims?: ProgrammeClaim[];
}

// Incidents (ADR 0050).
export interface IncidentHead {
  id: string;
  title: string;
  summary: string | null;
  status: "open" | "closed";
  openedAt: string;
  openedBy: string;
  closedAt: string | null;
  closedBy: string | null;
}

export interface IncidentRow extends IncidentHead {
  decisions: number;
  losses: number;
  costs: number;
  notes: number;
}

export interface IncidentItem {
  id: string;
  kind: "decision" | "loss" | "cost" | "note";
  addedAt: string;
  addedBy: string;
  decision?: {
    id: string;
    agent: string;
    tool: string;
    outcome: Outcome;
    status: string;
    reasons: string[];
    amountMinor: number | null;
    currency: string | null;
    exposure: Exposure[];
    createdAt: string;
  } | null;
  loss?: {
    id: string;
    kind: string;
    agent: string;
    amountMinor: number;
    recoveredMinor: number;
    currency: string;
    status: string;
  } | null;
  cost?: { kind: string; amountMinor: number; currency: string; text: string | null };
  text?: string | null;
}

export interface Incident extends IncidentHead {
  timeline: IncidentItem[];
  totals: { currency: string; lostMinor: number; recoveredMinor: number; costMinor: number }[];
}

// GET /v1/certification: where the organisation stands against the
// Riskbound standard, and its certificate if it holds one (ADR 0049).
export interface CertificationStatus {
  standard: string;
  met: boolean;
  results: { id: string; asks: string; found: string; met: boolean }[];
  // False on a server with no signing key: it issues nothing.
  canSign: boolean;
  certificate: Certificate | null;
}

export interface Certificate {
  id: string;
  name: string;
  domain: string;
  standard: string;
  issuedAt: string;
  issuedBy: string;
  status: "certified" | "lapsed";
  checkedAt: string;
  failing: string[];
  listed: boolean;
}

// GET /v1/exposure: what each tool exposes, and where that comes from.
export interface ToolExposure {
  tool: string;
  kinds: Exposure[];
  // set: an admin set it. stated: the agent's code says so. guessed: read
  // from the tool's name. none: nothing was said or recognised.
  source: "set" | "stated" | "guessed" | "none";
  setBy: string | null;
  updatedAt: string | null;
  // Decisions on the tool in the last thirty days.
  decisions: number;
}

export interface DecisionRow {
  id: string;
  agent: string;
  tool: string;
  params: Record<string, unknown>;
  outcome: Outcome;
  status: string;
  reasons: string[];
  policyVersion: number | null;
  amountMinor: number | null;
  currency: string | null;
  findings: Finding[];
  // What the action exposes: a customer, the public, money or data. Absent
  // on an older server, empty when nothing was stated or recognised.
  exposure?: Exposure[];
  // The run this decision was made in, if the agent named one.
  runId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Agent {
  id: string;
  key: string;
  name: string;
  status: "active" | "paused" | "killed";
  dailySpendCapMinor: number | null;
  ratePerMinute: number | null;
  // The budget for one run of the agent. Null means no limit. Missing on a
  // backend from before run budgets.
  runMaxActions?: number | null;
  runMaxSpendMinor?: number | null;
  runMaxMinutes?: number | null;
  createdAt: string;
  updatedAt: string;
}

// What a run has used so far, by agent, and whether a person stopped it.
export interface RunControl {
  runId: string;
  stopped: { at: string; by: string; reason: string | null } | null;
  agents: {
    agent: string;
    actions: number;
    spentMinor: number;
    firstAt: string;
    lastAt: string;
    budget: {
      maxActions: number | null;
      maxSpendMinor: number | null;
      maxMinutes: number | null;
    };
  }[];
}

export interface PolicyVersion {
  version: number;
  active: boolean;
  note: string | null;
  sourceHash: string;
  createdAt: string;
  activatedAt: string | null;
}

export interface ChainCheck {
  ok: boolean;
  checked: number;
  brokenAtSeq: number | null;
}

// From GET /v1/edition (src/edition/edition.ts in the backend).
export interface Edition {
  edition: "community" | "enterprise";
  features: ("sso" | "kms_signing" | "evidence_sealing" | "insure")[];
}

// ---- Evidence (Phase 3). From ../src/modules/evidence (seals: the sealing port).

export interface SealFinding {
  problem: string;
  seq: number | null;
  detail: string;
}

export interface SealReport {
  enabled: boolean;
  count: number;
  sealedThroughSeq: number | null;
  unsealed: { fromSeq: number; toSeq: number; count: number } | null;
  store: { checked: boolean; objects: number; newestKey: string | null; error: string | null };
  status: {
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    failures: number;
    lastError: string | null;
    nextAttemptAt: string | null;
  } | null;
  findings: SealFinding[];
}

export interface VerifyReport extends ChainCheck {
  problem: string | null;
  chain: { ok: boolean; brokenAtSeq: number | null };
  signatures: {
    signed: number;
    unsigned: number;
    invalid: number;
    outsideKeyWindow: number;
    firstInvalidSeq: number | null;
    legacyUnsignedThroughSeq: number | null;
    keyIds: string[];
  };
  fullySigned: boolean;
  seals: SealReport;
}

export interface SigningKeyUse {
  keyId: string;
  known: boolean;
  algorithm: string | null;
  publicKeyPem: string | null;
  firstUsedAt: string | null;
  retiredAt: string | null;
  current: boolean;
  events: number;
  firstSeq: number;
  lastSeq: number;
  firstEventAt: string;
  lastEventAt: string;
}

export interface SigningKeys {
  unsignedEvents: number;
  keyWindowGraceSeconds: number;
  keys: SigningKeyUse[];
}

export interface PolicyDetail extends PolicyVersion {
  source: string;
}

export interface PolicyResult {
  outcome: Outcome;
  reasons: string[];
}

export interface SimulateResult {
  draft: PolicyResult | null;
  live: (PolicyResult & { version: number }) | null;
}

// ---- Watch (Phase 4). From ../src/modules/watch.

export type OutcomeCounts = Record<Outcome, number>;

export interface ToolUsage {
  tool: string;
  requests: number;
  outcomes: OutcomeCounts;
  amounts: { currency: string; maxMinor: number; totalMinor: number; count: number }[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface AgentInventory {
  key: string;
  name: string | null;
  registered: boolean;
  status: "active" | "paused" | "killed" | "unregistered";
  dailySpendCapMinor: number | null;
  ratePerMinute: number | null;
  requests: number;
  outcomes: OutcomeCounts;
  statuses: Record<string, number>;
  results: { executed: number; failed: number };
  approvals: { approved: number; rejected: number; expired: number; pending: number };
  via: { sdk: number; gateway: number; direct: number };
  tools: ToolUsage[];
  firstSeenAt: string | null;
  lastSeenAt: string | null;
}

export type ScorePartName = "reach" | "autonomy" | "robustness" | "controls" | "track_record";
export type Band = "low" | "medium" | "high";

export interface ScorePart {
  name: ScorePartName;
  score: number | null;
  enough: boolean;
  weight: number;
  why: string[];
  inputs: Record<string, unknown>;
}

export interface RiskScore {
  method: string;
  agent: string;
  overall: number | null;
  band: Band | null;
  enough: boolean;
  missing: ScorePartName[];
  parts: ScorePart[];
  window: { start: string; end: string; days: number };
}

export interface SavedScore {
  id: string;
  agent: string;
  method: string;
  overall: number | null;
  detail: RiskScore;
  windowStart: string;
  windowEnd: string;
  savedAt: string;
}

export interface FailureGroup {
  id: string;
  kind: "blocked" | "failed" | "rejected" | "expired";
  cause: string;
  label: string;
  tool: string;
  count: number;
  agents: string[];
  firstAt: string;
  lastAt: string;
  sampleDecisionIds: string[];
  sampleDetail: string | null;
  grouper: string;
}

export interface FailureReport {
  window: { start: string; end: string; days: number };
  grouper: string;
  failures: number;
  truncated: boolean;
  groups: FailureGroup[];
}

// ---- Standards packs (Phase 5). From ../src/modules/standards.

export type Coverage = "full" | "partial" | "none";
export type ControlStatus = "in_use" | "no_activity" | "off" | "failing";
export type EvidenceStatus =
  "backed" | "partly_backed" | "no_activity" | "failing" | "not_applicable";

export interface FrameworkInfo {
  id: string;
  name: string;
  publisher: string;
  edition: string;
  source: string;
  catalogVersion: string;
  scope: string;
}

export interface FrameworkList {
  disclaimer: string;
  frameworks: (FrameworkInfo & { items: number; coverage: Record<Coverage, number> })[];
}

export interface EventSample {
  seq: number;
  type: string;
  created_at: string;
  decision_id: string | null;
  fields: Record<string, unknown>;
}

export interface ControlEvidence {
  control: string;
  name: string;
  what: string;
  where: string;
  status: ControlStatus;
  summary: string;
  figures: { label: string; value: number | string | boolean | null }[];
  samples: EventSample[];
}

export interface StandardsItem {
  id: string;
  ref: string | null;
  title: string;
  group: string;
  coverage: Coverage;
  controls: string[];
  why: string;
  gaps: string | null;
  unsure: string | null;
  evidenceStatus: EvidenceStatus;
}

export interface StandardsReport {
  format: string;
  disclaimer: string;
  framework: FrameworkInfo;
  tenantId: string;
  generatedAt: string;
  window: { from: string; to: string; days: number };
  summary: {
    items: number;
    coverage: Record<Coverage, number>;
    evidence: Record<EvidenceStatus, number>;
  };
  controls: ControlEvidence[];
  items: StandardsItem[];
  evidenceLog: {
    ok: boolean;
    checked: number;
    problem: string | null;
    chainOk: boolean;
    signed: number;
    fullySigned: boolean;
    headSeq: number | null;
    headHash: string | null;
    seals: { enabled: boolean; count: number; sealedThroughSeq: number | null };
  };
}

// The behaviour model (ADR 0021).
export interface AmountStats {
  n: number;
  median: number;
  p95: number;
  max: number;
}

export interface ToolProfile {
  count: number;
  share: number;
  fields: string[];
  categories: Record<string, string[]>;
  amount: AmountStats | null;
}

export interface BehaviourProfile {
  method: string;
  learnedFrom: number;
  window: { from: string | null; to: string | null };
  tools: Record<string, ToolProfile>;
  hours: number[];
  busyHour: number;
}

export interface UnusualAction {
  decisionId: string;
  tool: string;
  outcome: Outcome;
  at: string;
  firstAt: string;
  count: number;
  score: number;
  band: Band;
  signals: { code: string; detail: string }[];
}

export type SuggestionKind = "allow_without_asking" | "block_without_asking";

export interface Suggestion {
  kind: SuggestionKind;
  agent: string;
  tool: string;
  amountMinor: number;
  evidence: { approved: number; rejected: number };
  summary: string;
  cedar: string;
}

export interface BehaviourOverview {
  agent: string;
  profile: BehaviourProfile;
  unusual: UnusualAction[];
  suggestions: Suggestion[];
}

// GET /v1/usage: checked actions in the current calendar month (UTC).
// The money in the actions Riskbound checked, for one currency, in minor
// units. `currency` is empty when an action named none.
export interface CurrencyValue {
  currency: string;
  actions: number;
  checked_minor: number;
  allowed_minor: number;
  held_minor: number;
  blocked_minor: number;
}

export interface ValueChecked {
  days: number;
  since: string;
  currencies: CurrencyValue[];
}

export interface Usage {
  period_start: string;
  period_end: string;
  checked_actions: number;
  // The month's allowance, or null when there is no limit.
  included: number | null;
  remaining: number | null;
}

// ---- Runs (traces, ADR 0029). From ../src/modules/traces.

// "abandoned": the caller never ended the run, so Riskbound closed and sealed
// it after a day with no new steps.
export type RunStatus = "open" | "ok" | "error" | "abandoned";

export interface Run {
  id: string;
  agent: string;
  name: string | null;
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
  steps: number;
  // Set when the run is closed and sealed into the evidence log.
  digest: string | null;
  closedEventSeq: number | null;
  // Set when the run's steps were deleted after the retention period. The run
  // and its seal remain. Missing when the API is older than this dashboard.
  purgedAt?: string | null;
}

// GET /v1/runs: a run with what its decisions came to.
export interface RunRow extends Run {
  decisions: Partial<OutcomeCounts>;
}

export type StepKind = "model" | "retrieval" | "tool" | "guardrail" | "agent" | "other";

// A text a step read or wrote. Riskbound holds its name, length and hash.
// It holds the text too only where the organisation has turned storing on
// and the agent asked for it (`stored`).
export interface StepText {
  name: string;
  chars: number;
  sha256: string;
  // Missing when the API is older than this dashboard.
  stored?: boolean;
}

export interface RunStep {
  id: string;
  parentId: string | null;
  seq: number;
  kind: StepKind;
  name: string;
  status: "ok" | "error";
  startedAt: string;
  endedAt: string;
  // Keys among model, provider, input_tokens, output_tokens, doc_count,
  // tool and error_type.
  attrs: Record<string, string | number>;
  io: StepText[];
  // What content screening found in the texts this step sent. `where` reads
  // like "text.document". Missing when the API is older than this dashboard.
  findings?: Finding[];
  // "sdk" is the agent's own account. "gateway" was recorded by the gateway.
  source: "sdk" | "gateway";
}

export interface RunDecision {
  id: string;
  stepId: string | null;
  agent: string;
  tool: string;
  outcome: Outcome;
  status: string;
  reasons: string[];
  policyVersion: number | null;
  amountMinor: number | null;
  currency: string | null;
  findings: Finding[];
  createdAt: string;
}

// GET /v1/runs/:id. `run` is null when decisions named a run whose steps
// never arrived.
export interface RunDetail {
  run: Run | null;
  steps: RunStep[];
  decisions: RunDecision[];
}

// GET /v1/runs/:id/verify.
export interface RunVerify {
  runId: string;
  sealed: boolean;
  ok: boolean;
  // The steps were deleted after the retention period, so there is nothing
  // left to compare with the seal. Missing when the API is older than this
  // dashboard: read that as false.
  purged?: boolean;
  eventSeq?: number;
  // `recomputed` is null when the run is purged.
  digest?: { sealed: string | null; stored: string | null; recomputed: string | null };
  problem: string | null;
}

// GET /v1/runs/:id/content: the text still kept for a run. Empty when the
// organisation does not store text, or when it has all been deleted.
export interface RunText {
  stepId: string;
  name: string;
  text: string;
  chars: number;
  // The text was cut to its first 16,000 characters before it was kept.
  truncated: boolean;
  expiresAt: string;
}

// GET and PUT /v1/runs/settings. "none": only names, lengths and hashes are
// held. "store": text an agent sends is kept for `contentRetentionDays`.
export type TraceContentMode = "none" | "store";

export interface TraceSettings {
  contentMode: TraceContentMode;
  contentRetentionDays: number;
}

// PUT /v1/runs/settings. `deleted` counts the texts removed by turning
// storing off.
export interface TraceSettingsSaved extends TraceSettings {
  deleted: number;
}

// ---- Alerts (docs/adr/0030).

export const ALERT_KINDS = [
  "blocked_repeatedly",
  "secret_found",
  "injection_found",
  "unusual_action",
  "risk_score_high",
  "kill_switch_on",
  "evidence_check_failed",
  "run_limit_reached",
  "tool_changed",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

// One alert. `agent` is null for an alert about the whole organisation.
// `detail` holds counts, codes and ids, never the params of an action.
export interface Alert {
  id: string;
  kind: AlertKind;
  agent: string | null;
  status: "open" | "resolved";
  summary: string;
  detail: Record<string, unknown>;
  decisionId: string | null;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

// GET /v1/alerts. `open` counts every open alert, not only those listed.
export interface AlertList {
  open: number;
  alerts: Alert[];
}

// A number is present only for a kind that reads one.
export interface AlertRule {
  enabled: boolean;
  threshold?: number;
  window_minutes?: number;
}

export type AlertRules = Record<AlertKind, AlertRule>;

// Where alert emails go (docs/adr/0030, second addendum). GET and PUT
// /v1/alerts/email. `available` is false on a server that sends no email.
export interface AlertEmail {
  available: boolean;
  enabled: boolean;
  // Empty means the default address.
  addresses: string[];
  // The address the organisation's invite was sent to, if it came from one.
  default_address: string | null;
}

// The most addresses the backend takes.
export const MAX_ALERT_ADDRESSES = 5;

// Who is emailed when an action waits for a person (GET /v1/approvals/email).
// The same shape as the alert email setting.
export type ApprovalEmail = AlertEmail;
export const MAX_APPROVAL_ADDRESSES = 5;

// ---- Policy replay (docs/adr/0031). POST /v1/policies/replay.

export interface ReplayChange {
  decisionId: string;
  at: string;
  agent: string;
  tool: string;
  amountMinor: number | null;
  currency: string | null;
  was: PolicyResult & { policyVersion: number | null };
  now: PolicyResult;
}

export interface ReplayResult {
  candidate: { kind: "draft" } | { kind: "version"; version: number };
  window: { from: string; to: string; days: number };
  found: number;
  capped: boolean;
  replayed: number;
  beforePolicy: number;
  notReached: number;
  unchanged: number;
  changed: number;
  errors: number;
  transitions: { from: Outcome; to: Outcome; count: number }[];
  rules: { rule: string; count: number }[];
  examples: ReplayChange[];
  notes: string[];
}

// People who sign in to the dashboard as themselves, with a passkey
// (ADR 0040).
export interface Person {
  id: string;
  email: string;
  name: string;
  role: "viewer" | "approver" | "admin";
  createdAt: string;
  createdBy: string;
  passkeys: { id: string; label: string | null; createdAt: string; lastUsedAt: string | null }[];
  // Whether the person has set a password. Absent on an older server.
  hasPassword?: boolean;
  // Whether a link to add a passkey is still waiting to be used.
  linkWaiting: boolean;
}

// A link to add a passkey. `url` is given once, and only when the link was
// not emailed to the person: someone then has to hand it over.
export interface PersonLink {
  emailed: boolean;
  url: string | null;
  expiresAt: string;
}

export interface PeopleRule {
  // Whether this server can sign people in with a passkey at all.
  available: boolean;
  on: boolean;
  people: number;
  adminsWhoCanSignIn: number;
}

// Passports (ADR 0041): a signed statement about an agent, and the
// organisations whose agents this one admits.
export interface PassportStatement {
  org: { id: string; name: string };
  agent: { name: string; title: string; registeredAt: string };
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
  record: { days: number; decisions: number; allowed: number; held: number; blocked: number };
}

export interface PassportOrg {
  // Whether this server can sign a passport at all.
  available: boolean;
  org: { id: string; name: string };
}

export interface PassportAdmission {
  available: boolean;
  mode: "none" | "listed";
  orgs: { orgId: string; label: string; addedAt: string; addedBy: string }[];
  seen: {
    passportId: string;
    orgId: string;
    orgName: string;
    agent: string;
    admitted: boolean;
    reason: string | null;
    // The rules it did not meet, when that is why. Missing on an older backend.
    unmet?: string[];
    firstSeenAt: string;
  }[];
}

// What this organisation requires of an outside agent (ADR 0045).
export type AttackTestLevel = "run" | "holds" | "holds_current";

export interface RequirementRules {
  key_bound?: boolean;
  bound_keys_only?: boolean;
  approved_tools_only?: boolean;
  people_only?: boolean;
  live_policy?: boolean;
  attack_test?: AttackTestLevel;
  attack_test_max_age_days?: number;
  min_decisions_30d?: number;
}

export interface Requirements {
  rules: RequirementRules;
  asks: { rule: string; asks: string }[];
  enforce: boolean;
  published: { id: string; name: string; at: string } | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface RequirementsCheck {
  id: string;
  name: string;
  agent: string;
  met: boolean;
  results: { rule: string; asks: string; found: string; met: boolean }[];
  note: string;
}

// What a failure cost (ADR 0043).
export type LossKind =
  | "wrong_amount"
  | "wrong_recipient"
  | "duplicate"
  | "should_not_have_run"
  | "unauthorised"
  | "data"
  | "other";

export interface Loss {
  id: string;
  decisionId: string | null;
  // What Riskbound had answered, or null when the action was never checked.
  decisionOutcome: Outcome | null;
  agent: string;
  tool: string | null;
  kind: LossKind;
  amountMinor: number;
  recoveredMinor: number;
  netMinor: number;
  currency: string;
  occurredAt: string;
  status: "open" | "closed";
  note: string | null;
  recordedAt: string;
  recordedBy: string;
}

export interface LossFigures {
  agent: string;
  currency: string;
  losses: number;
  notChecked: number;
  grossMinor: number;
  recoveredMinor: number;
  netMinor: number;
  movedMinor: number;
  ranActions: number;
  lossRateBps: number | null;
  byKind: { kind: LossKind; losses: number; netMinor: number }[];
}

export type BenchmarkMetric =
  "blocked_share" | "held_share" | "failed_share" | "losses_per_10k_actions" | "loss_rate_bps";

export interface Benchmark {
  windowDays: number;
  minOrganisations: number;
  minDecisions: number;
  own: { decisions: number; enough: boolean } & Record<BenchmarkMetric, number | null>;
  pooled: {
    metric: BenchmarkMetric;
    organisations: number;
    p25: number;
    median: number;
    p75: number;
  }[];
}
