import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { serverEnv } from "./env";
import type { Role } from "./roles";
import { readSession } from "./session";
import type {
  Agent,
  AgentInventory,
  Alert,
  AlertList,
  AlertEmail,
  ApprovalEmail,
  AlertRules,
  BehaviourOverview,
  ChainCheck,
  AgentTool,
  AttackTest,
  BindingRule,
  ToolsRule,
  ValueChecked,
  CreatedKey,
  Certificate,
  CertificationStatus,
  Billing,
  DecisionRow,
  Incident,
  IncidentRow,
  Programme,
  Exposure,
  ToolExposure,
  Edition,
  FailureReport,
  FrameworkList,
  KeyView,
  Outcome,
  Benchmark,
  Loss,
  LossFigures,
  LossKind,
  PassportAdmission,
  RequirementRules,
  Requirements,
  RequirementsCheck,
  PassportOrg,
  PassportStatement,
  PendingApproval,
  PeopleRule,
  Person,
  PersonLink,
  PolicyDetail,
  PolicyVersion,
  ReplayResult,
  RiskScore,
  RunControl,
  RunDetail,
  RunRow,
  RunText,
  RunVerify,
  SavedScore,
  SetupState,
  SigningKeys,
  SimulateResult,
  StandardsReport,
  Tenant,
  TraceContentMode,
  TraceSettings,
  TraceSettingsSaved,
  Usage,
  VerifyReport,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    // The backend's error code, such as "sso_required".
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

// The backend's code for a call the signed-in person's role may not make.
const ROLE_REQUIRED = "role_required";
// And for one that only a person signed in as themselves may make, such as
// turning "people only" on. The session is fine: the page shows the message.
const NOT_A_PERSON = "not_a_person";

// Every call says it comes from the dashboard. A tenant that requires SSO
// then refuses an admin key here, while machines keep using theirs.
const CLIENT_HEADER = { "x-riskbound-client": "dashboard" };

type Method = "GET" | "POST" | "PUT";

// Calls the backend with a given key, or with none for the SSO sign-in
// steps. Never cached: every read is live.
export async function callWithKey<T>(
  apiKey: string | null,
  path: string,
  init: { method?: Method; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(`${serverEnv().apiUrl}${path}`, {
    method: init.method ?? "GET",
    headers: {
      ...CLIENT_HEADER,
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const fields = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const message =
      "message" in fields ? String(fields.message) : `The backend answered ${res.status}`;
    throw new ApiError(res.status, message, typeof fields.code === "string" ? fields.code : null);
  }
  return body as T;
}

// The signed-in caller. Sends anyone without a valid session to sign in.
export async function requireSession() {
  const session = await readSession();
  if (!session) redirect("/login");
  return session;
}

// Calls the backend with the session's credential. Exported for the
// Enterprise pages copied in from ee/dashboard (scripts/ee-overlay.mjs).
export async function callApi<T>(path: string, init?: { method?: Method; body?: unknown }) {
  const session = await requireSession();
  try {
    return await callWithKey<T>(session.apiKey, path, init);
  } catch (err) {
    // The tenant now requires SSO, and this session holds an admin key.
    if (err instanceof ApiError && err.code === "sso_required" && session.kind === "key") {
      redirect("/login?sso_required=1");
    }
    // The organisation now signs people in with a passkey, and this session
    // holds an admin key.
    if (err instanceof ApiError && err.code === "person_required" && session.kind === "key") {
      redirect("/login?person_required=1");
    }
    if (err instanceof ApiError && err.status === 403 && err.code === NOT_A_PERSON) throw err;
    // The person's role may not do this. The session is fine, so the page or
    // action that asked shows the backend's message.
    if (err instanceof ApiError && err.status === 403 && err.code === ROLE_REQUIRED) throw err;
    // A revoked key or an ended SSO session, or a key that lost its role.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      redirect("/login?expired=1");
    }
    throw err;
  }
}

// Streams a file from the backend to the browser, for the download routes.
// Goes through this server so the credential never reaches the browser, and
// checks the session itself, like every action. `errors` gives the text for
// backend statuses that need their own message, such as 404.
export async function downloadFromApi(
  request: Request,
  path: string,
  file: { type: string; name: string },
  errors: Record<number, string> = {},
): Promise<Response> {
  const session = await readSession();
  if (!session) return NextResponse.redirect(new URL("/login", request.url));

  let res: Response;
  try {
    res = await fetch(`${serverEnv().apiUrl}${path}`, {
      headers: { ...CLIENT_HEADER, authorization: `Bearer ${session.apiKey}` },
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return new NextResponse("Riskbound could not be reached. Try again.", { status: 502 });
  }
  if (res.status === 403) {
    // A role that may not have this file keeps its session and is told why.
    const refused = (await res.json().catch(() => null)) as {
      code?: unknown;
      message?: unknown;
    } | null;
    if (refused?.code === ROLE_REQUIRED) {
      return new NextResponse(
        typeof refused.message === "string" ? refused.message : "Your role may not download this.",
        { status: 403 },
      );
    }
  }
  if (res.status === 401 || res.status === 403) {
    return NextResponse.redirect(new URL("/login?expired=1", request.url));
  }
  const error = errors[res.status];
  if (error) return new NextResponse(error, { status: res.status });
  if (!res.ok || !res.body) {
    return new NextResponse(`The backend answered ${res.status}.`, { status: 502 });
  }
  return new NextResponse(res.body, {
    headers: {
      "content-type": res.headers.get("content-type") ?? file.type,
      "content-disposition":
        res.headers.get("content-disposition") ?? `attachment; filename="${file.name}"`,
      "cache-control": "no-store",
    },
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

// How far a self-hosted install has got. Asked with no key, before anyone
// signs in. Null when the backend cannot be reached: the pages then work as
// they always have.
export async function setupState(): Promise<SetupState | null> {
  try {
    return await callWithKey<SetupState>(null, "/v1/setup");
  } catch {
    return null;
  }
}

// Which edition the backend runs (GET /v1/edition), asked with no key.
// Null when the backend cannot be reached or is too old to say.
export async function backendEdition(): Promise<Edition | null> {
  try {
    return await callWithKey<Edition>(null, "/v1/edition");
  } catch {
    return null;
  }
}

// Readers that several parts of one page ask for. `cache` serves the calls
// made while one request renders from a single fetch. Nothing is kept
// between requests, and an action's own calls are never served from it.
const tenant = cache(() => callApi<Tenant>("/v1/tenant"));
const policies = cache(() => callApi<PolicyVersion[]>("/v1/policies"));
const programme = cache(() => callApi<Programme>("/v1/programme").catch(() => null));
const bindingRule = cache(() => callApi<BindingRule>("/v1/keys/binding-rule").catch(() => null));
// The time is taken with the data, so "time left" matches what was fetched.
const pendingApprovals = cache(async () => ({
  items: await callApi<PendingApproval[]>("/v1/approvals"),
  fetchedAt: Date.now(),
}));

export const api = {
  tenant,
  // This month's checked actions. Null on a backend from before the route.
  usage: () => callApi<Usage>("/v1/usage").catch(() => null),
  // The money in the actions checked over the last 30 days. Null on a
  // backend from before the route.
  value: () => callApi<ValueChecked>("/v1/usage/value?days=30").catch(() => null),
  keys: () => callApi<KeyView[]>("/v1/keys"),
  // `agents` binds an agent key to the agents it may act for. A backend
  // from before bound keys ignores it and makes a key for any agent.
  createKey: (name: string, role: "agent" | "admin" | "feed", actor: string, agents?: string[]) =>
    callApi<CreatedKey>("/v1/keys", {
      method: "POST",
      body: { name, role, actor, ...(agents?.length ? { agents } : {}) },
    }),
  // Attack tests, newest first. Null on a backend from before them.
  attackTests: () =>
    callApi<{ tests: AttackTest[] }>("/v1/attack-tests")
      .then((r) => r.tests)
      .catch(() => null),
  runAttackTest: (actor: string) =>
    callApi<AttackTest>("/v1/attack-tests", { method: "POST", body: { actor } }),
  publishAttackTest: (id: string, name: string, actor: string) =>
    callApi<AttackTest>(`/v1/attack-tests/${id}/publish`, {
      method: "POST",
      body: { name, actor },
    }),
  unpublishAttackTest: (id: string) =>
    callApi<AttackTest>(`/v1/attack-tests/${id}/unpublish`, { method: "POST", body: {} }),
  // The tools agents are offered, as the gateway reported them. Null on a
  // backend from before approved tools.
  tools: () =>
    callApi<{ tools: AgentTool[] }>("/v1/tools")
      .then((r) => r.tools)
      .catch(() => null),
  // What a failure cost, and the pooled benchmark (ADR 0043). Null on an
  // older backend.
  losses: () =>
    callApi<{ losses: Loss[] }>("/v1/losses?limit=200")
      .then((r) => r.losses)
      .catch(() => null),
  lossFigures: (windowDays: number) =>
    callApi<{ figures: LossFigures[] }>(`/v1/losses/figures?window_days=${windowDays}`)
      .then((r) => r.figures)
      .catch(() => []),
  recordLoss: (
    input: {
      decisionId?: string;
      agent?: string;
      kind: LossKind;
      amountMinor: number;
      recoveredMinor: number;
      currency?: string;
      occurredAt?: string;
      note?: string;
    },
    actor: string,
  ) =>
    callApi<Loss>("/v1/losses", {
      method: "POST",
      body: {
        decision_id: input.decisionId,
        agent: input.agent,
        kind: input.kind,
        amount_minor: input.amountMinor,
        recovered_minor: input.recoveredMinor,
        currency: input.currency,
        occurred_at: input.occurredAt,
        note: input.note,
        actor,
      },
    }),
  updateLoss: (
    id: string,
    change: { recoveredMinor?: number; status?: "open" | "closed" },
    actor: string,
  ) =>
    callApi<Loss>(`/v1/losses/${encodeURIComponent(id)}`, {
      method: "POST",
      body: { recovered_minor: change.recoveredMinor, status: change.status, actor },
    }),
  benchmarkOptIn: () => callApi<{ on: boolean }>("/v1/benchmark/opt-in").catch(() => null),
  setBenchmarkOptIn: (on: boolean, actor: string) =>
    callApi<{ on: boolean }>("/v1/benchmark/opt-in", { method: "PUT", body: { on, actor } }),
  benchmark: (windowDays: number) =>
    callApi<Benchmark>(`/v1/benchmark?window_days=${windowDays}`).catch(() => null),
  // Puts a published attack test in the public list, or takes it out
  // (ADR 0045).
  listAttackTest: (id: string, on: boolean, actor: string) =>
    callApi<AttackTest>(`/v1/attack-tests/${id}/list`, { method: "POST", body: { on, actor } }),
  // What this organisation requires of an outside agent (ADR 0045). Null on
  // an older backend.
  requirements: () => callApi<Requirements>("/v1/requirements").catch(() => null),
  setRequirements: (rules: RequirementRules, enforce: boolean, actor: string) =>
    callApi<Requirements>("/v1/requirements", { method: "PUT", body: { rules, enforce, actor } }),
  publishRequirements: (name: string, actor: string) =>
    callApi<Requirements>("/v1/requirements/publish", { method: "POST", body: { name, actor } }),
  unpublishRequirements: (actor: string) =>
    callApi<Requirements>("/v1/requirements/unpublish", { method: "POST", body: { actor } }),
  checkRequirements: (id: string, agent: string) =>
    callApi<RequirementsCheck>(`/v1/requirements/check/${encodeURIComponent(id)}`, {
      method: "POST",
      body: { agent },
    }),
  // Passports (ADR 0041). Null on an older backend.
  passportOrg: () => callApi<PassportOrg>("/v1/passports/org").catch(() => null),
  passportPreview: (agent: string) =>
    callApi<PassportStatement>(`/v1/passports/preview?agent=${encodeURIComponent(agent)}`),
  passportAdmission: () => callApi<PassportAdmission>("/v1/passports/admission").catch(() => null),
  setPassportAdmission: (mode: "none" | "listed", actor: string) =>
    callApi<PassportAdmission>("/v1/passports/admission", { method: "PUT", body: { mode, actor } }),
  admitOrg: (orgId: string, label: string, actor: string) =>
    callApi<PassportAdmission>("/v1/passports/admission/orgs", {
      method: "POST",
      body: { org_id: orgId, label, actor },
    }),
  removeAdmittedOrg: (orgId: string, actor: string) =>
    callApi<PassportAdmission>("/v1/passports/admission/orgs/remove", {
      method: "POST",
      body: { org_id: orgId, actor },
    }),
  // People who sign in as themselves (ADR 0040). Null on an older backend.
  people: () =>
    callApi<{ people: Person[] }>("/v1/people")
      .then((r) => r.people)
      .catch(() => null),
  peopleRule: () => callApi<PeopleRule>("/v1/people/rule").catch(() => null),
  setPeopleRule: (on: boolean, actor: string) =>
    callApi<PeopleRule>("/v1/people/rule", { method: "PUT", body: { on, actor } }),
  me: () =>
    callApi<{ person: Person | null }>("/v1/people/me")
      .then((r) => r.person)
      .catch(() => null),
  // Billing (ADR 0051). Null on a server from before it.
  billing: () => callApi<Billing>("/v1/billing").catch(() => null),
  billingLink: (kind: "checkout" | "portal", actor: string) =>
    callApi<{ url: string }>(`/v1/billing/${kind}`, { method: "POST", body: { actor } }),
  // The cover programme (ADR 0052). Null on a server from before it.
  programme,
  enrolInProgramme: (version: string, actor: string) =>
    callApi<Programme>("/v1/programme/enrol", {
      method: "POST",
      body: { accept_terms_version: version, actor },
    }),
  leaveProgramme: (actor: string) =>
    callApi<Programme>("/v1/programme/leave", { method: "POST", body: { actor } }),
  claimUnderProgramme: (incidentId: string, amountMinor: number, actor: string) =>
    callApi<unknown>("/v1/programme/claims", {
      method: "POST",
      body: { incident_id: incidentId, amount_minor: amountMinor, actor },
    }),
  withdrawProgrammeClaim: (id: string, actor: string) =>
    callApi<Programme>(`/v1/programme/claims/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      body: { actor },
    }),
  // Incidents (ADR 0050). Null on a server from before them.
  incidents: () =>
    callApi<{ incidents: IncidentRow[] }>("/v1/incidents?limit=100")
      .then((r) => r.incidents)
      .catch(() => null),
  incident: (id: string) =>
    callApi<Incident>(`/v1/incidents/${encodeURIComponent(id)}`).catch(() => null),
  openIncident: (
    title: string,
    summary: string | undefined,
    decisionIds: string[],
    actor: string,
  ) =>
    callApi<Incident>("/v1/incidents", {
      method: "POST",
      body: { title, summary, decision_ids: decisionIds, actor },
    }),
  addIncidentItem: (id: string, item: Record<string, unknown>, actor: string) =>
    callApi<Incident>(`/v1/incidents/${encodeURIComponent(id)}/items`, {
      method: "POST",
      body: { ...item, actor },
    }),
  setIncidentStatus: (id: string, status: "close" | "reopen", actor: string) =>
    callApi<Incident>(`/v1/incidents/${encodeURIComponent(id)}/${status}`, {
      method: "POST",
      body: { actor },
    }),
  // Riskbound Certified (ADR 0049). Null on a server from before it.
  certification: () => callApi<CertificationStatus>("/v1/certification").catch(() => null),
  issueCertificate: (name: string, actor: string) =>
    callApi<Certificate>("/v1/certification/issue", { method: "POST", body: { name, actor } }),
  listCertificate: (on: boolean, actor: string) =>
    callApi<Certificate>("/v1/certification/list", { method: "POST", body: { on, actor } }),
  withdrawCertificate: () =>
    callApi<void>("/v1/certification/withdraw", { method: "POST", body: {} }),
  // What each tool exposes (ADR 0047). Null on a server from before it.
  toolExposure: () =>
    callApi<{ tools: ToolExposure[] }>("/v1/exposure")
      .then((r) => r.tools)
      .catch(() => null),
  // `kinds: null` takes an admin's setting away.
  setToolExposure: (tool: string, kinds: Exposure[] | null, actor: string) =>
    callApi<void>("/v1/exposure", { method: "PUT", body: { tool, kinds, actor } }),
  setMyPassword: (password: string, current?: string) =>
    callApi<void>("/v1/people/me/password", {
      method: "POST",
      body: { new_password: password, current_password: current },
    }),
  addPerson: (email: string, name: string, role: Role, actor: string) =>
    callApi<{ person: Person; link: PersonLink }>("/v1/people", {
      method: "POST",
      body: { email, name, role, actor },
    }),
  setPersonRole: (id: string, role: Role, actor: string) =>
    callApi<void>(`/v1/people/${encodeURIComponent(id)}/role`, {
      method: "POST",
      body: { role, actor },
    }),
  newPersonLink: (id: string, actor: string) =>
    callApi<PersonLink>(`/v1/people/${encodeURIComponent(id)}/link`, {
      method: "POST",
      body: { actor },
    }),
  removePerson: (id: string, actor: string) =>
    callApi<void>(`/v1/people/${encodeURIComponent(id)}/remove`, {
      method: "POST",
      body: { actor },
    }),
  removePasskey: (id: string, actor: string) =>
    callApi<void>(`/v1/people/passkeys/${encodeURIComponent(id)}/remove`, {
      method: "POST",
      body: { actor },
    }),
  removeMyPasskey: (id: string) =>
    callApi<void>(`/v1/people/me/passkeys/${encodeURIComponent(id)}/remove`, {
      method: "POST",
    }),
  myPasskeyOptions: () =>
    callApi<Record<string, unknown>>("/v1/people/me/passkey-options", { method: "POST" }),
  addMyPasskey: (response: unknown, label: string) =>
    callApi<{ id: string }>("/v1/people/me/passkeys", {
      method: "POST",
      body: { response, label },
    }),
  toolsRule: () => callApi<ToolsRule>("/v1/tools/rule").catch(() => null),
  setToolsRule: (approvedOnly: boolean, actor: string) =>
    callApi<ToolsRule>("/v1/tools/rule", {
      method: "PUT",
      body: { approved_only: approvedOnly, actor },
    }),
  approveTools: (agent: string, server: string, actor: string, tools?: string[]) =>
    callApi<{ approved: string[] }>("/v1/tools/approve", {
      method: "POST",
      body: { agent, server, actor, ...(tools ? { tools } : {}) },
    }),
  // Null on a backend from before bound keys.
  bindingRule,
  setBindingRule: (boundOnly: boolean, actor: string) =>
    callApi<BindingRule>("/v1/keys/binding-rule", {
      method: "PUT",
      body: { bound_only: boundOnly, actor },
    }),
  createGatewayKey: (name: string, agents: string[]) =>
    callApi<CreatedKey>("/v1/gateway-keys", { method: "POST", body: { name, agents } }),
  revokeKey: (id: string, actor: string) =>
    callApi(`/v1/keys/${encodeURIComponent(id)}/revoke`, { method: "POST", body: { actor } }),
  registerAgent: (body: {
    key: string;
    name: string;
    daily_spend_cap_minor?: number;
    rate_per_minute?: number;
  }) => callApi<Agent>("/v1/agents", { method: "POST", body }),
  pendingApprovals,
  // Counts by outcome over the last 24 hours, from the newest 200 decisions.
  lastDay: async () => {
    const rows = await callApi<DecisionRow[]>("/v1/decisions?limit=200");
    const since = Date.now() - DAY_MS;
    const counts: Record<Outcome, number> = { allow: 0, ask_human: 0, dry_run: 0, block: 0 };
    let total = 0;
    for (const d of rows) {
      if (new Date(d.createdAt).getTime() < since) continue;
      counts[d.outcome] += 1;
      total += 1;
    }
    // If all 200 fall inside the day, there may be more than shown.
    return { counts, total, capped: rows.length === 200 && total === 200 };
  },
  decisions: (
    options: { limit?: number; before?: string; outcome?: Outcome; exposure?: Exposure } = {},
  ) => {
    const query = new URLSearchParams();
    query.set("limit", String(options.limit ?? 50));
    if (options.before) query.set("before", options.before);
    if (options.outcome) query.set("outcome", options.outcome);
    if (options.exposure) query.set("exposure", options.exposure);
    return callApi<DecisionRow[]>(`/v1/decisions?${query}`);
  },
  // Runs (traces), newest first. `before` is the startedAt of the last row.
  runs: (options: { limit?: number; before?: string; agent?: string } = {}) => {
    const query = new URLSearchParams();
    query.set("limit", String(options.limit ?? 50));
    if (options.before) query.set("before", options.before);
    if (options.agent) query.set("agent", options.agent);
    return callApi<RunRow[]>(`/v1/runs?${query}`);
  },
  run: (id: string) => callApi<RunDetail>(`/v1/runs/${encodeURIComponent(id)}`),
  // Checks a run's steps against the digest sealed in the evidence log.
  verifyRun: (id: string) => callApi<RunVerify>(`/v1/runs/${encodeURIComponent(id)}/verify`),
  // The text still kept for a run. Empty unless the organisation stores text.
  // The backend records a read that finds text in the evidence log, with the
  // reader's name (event run.content_read).
  runContent: (id: string) => callApi<RunText[]>(`/v1/runs/${encodeURIComponent(id)}/content`),
  // Whether this organisation keeps the text of traces, and for how long.
  traceSettings: () => callApi<TraceSettings>("/v1/runs/settings"),
  // Turning storing off deletes every kept text at once.
  setTraceSettings: (mode: TraceContentMode, days: number, actor: string) =>
    callApi<TraceSettingsSaved>("/v1/runs/settings", {
      method: "PUT",
      body: { content_mode: mode, content_retention_days: days, actor },
    }),
  // Open alerts first in time order, then the recently resolved.
  alerts: async () => {
    const [open, resolved] = await Promise.all([
      callApi<AlertList>("/v1/alerts?status=open&limit=100"),
      callApi<AlertList>("/v1/alerts?status=resolved&limit=20"),
    ]);
    return { open: open.alerts, openCount: open.open, resolved: resolved.alerts };
  },
  alertRules: async () => (await callApi<{ rules: AlertRules }>("/v1/alerts/rules")).rules,
  setAlertRules: async (rules: Partial<AlertRules>, actor: string) =>
    (
      await callApi<{ rules: AlertRules }>("/v1/alerts/rules", {
        method: "PUT",
        body: { rules, actor },
      })
    ).rules,
  // Who is emailed about a held action. Null on a backend from before the
  // route, so the page is shown without the section.
  approvalEmail: () => callApi<ApprovalEmail>("/v1/approvals/email").catch(() => null),
  setApprovalEmail: (enabled: boolean, addresses: string[], actor: string) =>
    callApi<ApprovalEmail>("/v1/approvals/email", {
      method: "PUT",
      body: { enabled, addresses, actor },
    }),
  alertEmail: () => callApi<AlertEmail>("/v1/alerts/email"),
  setAlertEmail: (enabled: boolean, addresses: string[], actor: string) =>
    callApi<AlertEmail>("/v1/alerts/email", {
      method: "PUT",
      body: { enabled, addresses, actor },
    }),
  resolveAlert: (id: string, actor: string) =>
    callApi<Alert>(`/v1/alerts/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      body: { actor },
    }),
  // What a draft or a stored version would have decided for past actions.
  // Reads only.
  replayPolicy: (body: {
    source?: string;
    version?: number;
    days: number;
    agent?: string;
    tool?: string;
  }) => callApi<ReplayResult>("/v1/policies/replay", { method: "POST", body }),
  agents: () => callApi<Agent[]>("/v1/agents"),
  policies,
  policy: (version: number) => callApi<PolicyDetail>(`/v1/policies/${version}`),
  // The text of the live version, or null when nothing is live yet.
  livePolicy: async () => {
    const live = (await policies()).find((p) => p.active);
    return live ? callApi<PolicyDetail>(`/v1/policies/${live.version}`) : null;
  },
  verifyChain: () => callApi<ChainCheck>("/v1/events/verify"),
  // The full check: chain, signatures, key windows and seals. The time is
  // taken with the data.
  verifyEvidence: async () => ({
    report: await callApi<VerifyReport>("/v1/events/verify"),
    checkedAt: Date.now(),
  }),
  signingKeys: () => callApi<SigningKeys>("/v1/events/keys"),

  // Watch.
  inventory: () => callApi<AgentInventory[]>("/v1/watch/inventory"),
  score: (agent: string, windowDays: number) =>
    callApi<RiskScore>(
      `/v1/watch/agents/${encodeURIComponent(agent)}/score?window_days=${windowDays}`,
    ),
  behaviour: (agent: string) =>
    callApi<BehaviourOverview>(`/v1/watch/agents/${encodeURIComponent(agent)}/behaviour`),
  savedScores: (agent: string) =>
    callApi<SavedScore[]>(`/v1/watch/agents/${encodeURIComponent(agent)}/scores?limit=20`),
  saveScores: (windowDays: number) =>
    callApi(`/v1/watch/scores?window_days=${windowDays}`, { method: "POST" }),
  failures: (options: { windowDays: number; agent?: string }) => {
    const query = new URLSearchParams({ window_days: String(options.windowDays) });
    if (options.agent) query.set("agent", options.agent);
    return callApi<FailureReport>(`/v1/watch/failures?${query}`);
  },

  // Standards packs.
  frameworks: () => callApi<FrameworkList>("/v1/standards"),
  standards: (framework: string, windowDays: number) =>
    callApi<StandardsReport>(
      `/v1/standards/${encodeURIComponent(framework)}?window_days=${windowDays}`,
    ),

  resolveApproval: (id: string, approve: boolean, resolvedBy: string, note?: string) =>
    callApi(`/v1/approvals/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      body: { approve, resolved_by: resolvedBy, note },
    }),
  setKillSwitch: (on: boolean, actor: string, reason?: string) =>
    callApi("/v1/kill-switch", { method: "POST", body: { on, actor, reason } }),
  simulate: (body: {
    source?: string;
    agent: string;
    tool: string;
    params: Record<string, unknown>;
    dry_run_supported: boolean;
    spent_today_minor: number;
  }) => callApi<SimulateResult>("/v1/policies/simulate", { method: "POST", body }),
  createPolicy: (source: string, note?: string) =>
    callApi<PolicyVersion>("/v1/policies", { method: "POST", body: { source, note } }),
  activatePolicy: (version: number, actor: string) =>
    callApi(`/v1/policies/${version}/activate`, { method: "POST", body: { actor } }),
  // What a run has used so far and whether it was stopped.
  runControl: (id: string) => callApi<RunControl>(`/v1/runs/${encodeURIComponent(id)}/control`),
  // Stops one run. Its later actions are blocked; the agent goes on.
  stopRun: (id: string, actor: string, reason?: string) =>
    callApi<RunControl>(`/v1/runs/${encodeURIComponent(id)}/stop`, {
      method: "POST",
      body: { actor, reason },
    }),
  // The budget for each run of one agent. Null takes a limit away.
  setRunBudget: (
    key: string,
    budget: { maxActions: number | null; maxSpendMinor: number | null; maxMinutes: number | null },
    actor: string,
  ) =>
    callApi(`/v1/agents/${encodeURIComponent(key)}/run-budget`, {
      method: "PUT",
      body: {
        max_actions: budget.maxActions,
        max_spend_minor: budget.maxSpendMinor,
        max_minutes: budget.maxMinutes,
        actor,
      },
    }),
  setAgentStatus: (key: string, status: Agent["status"], actor: string) =>
    callApi(`/v1/agents/${encodeURIComponent(key)}/status`, {
      method: "POST",
      body: { status, actor },
    }),
};
