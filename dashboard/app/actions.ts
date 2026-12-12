"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { ApiError, api, callWithKey } from "@/lib/api";
import { clearSession, readSession, writeSession } from "@/lib/session";
import { STARTER_POLICY } from "@/lib/policy-template";
import {
  ALERT_KINDS,
  MAX_ALERT_ADDRESSES,
  MAX_APPROVAL_ADDRESSES,
  type Agent,
  type AlertRule,
  type AlertRules,
  type KeyRole,
  type ReplayResult,
  type SimulateResult,
  type Tenant,
  type TraceContentMode,
} from "@/lib/types";

// Every action re-checks the session itself. Actions can be called directly
// with a POST, so the page that shows the button proves nothing.

export interface ActionState {
  error?: string;
}

// An agent's name as code uses it.
const AGENT_NAME = /^[a-z0-9][a-z0-9_-]*$/;

const message = (err: unknown) =>
  err instanceof ApiError ? err.message : "Riskbound could not be reached. Try again.";

export async function signIn(_prev: ActionState, form: FormData): Promise<ActionState> {
  const apiKey = String(form.get("apiKey") ?? "").trim();
  const actor = String(form.get("actor") ?? "").trim();
  if (!apiKey.startsWith("rb_")) return { error: "Paste a Riskbound API key. It starts with rb_." };
  if (!actor) return { error: "Enter your name. It is recorded on every approval you make." };

  try {
    // Only an admin key can read the tenant, so this checks the role too.
    await callWithKey<Tenant>(apiKey, "/v1/tenant");
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return { error: "That key is unknown or revoked." };
    }
    if (err instanceof ApiError && err.code === "sso_required") {
      return { error: "Your organisation signs in with SSO. Use Sign in with SSO." };
    }
    if (err instanceof ApiError && err.code === "person_required") {
      return {
        error:
          "People of your organisation sign in with a passkey. Use Sign in with a passkey. Admin keys are for machines.",
      };
    }
    if (err instanceof ApiError && err.status === 403) {
      return { error: "That is an agent key. Sign in with an admin key." };
    }
    return { error: message(err) };
  }

  await writeSession(apiKey, actor, "key");
  // Only the first-run page may ask to come back. Anything else goes home,
  // so the field cannot send anyone to another site.
  redirect(form.get("next") === "/setup" ? "/setup" : "/");
}

export async function signOut(): Promise<void> {
  const session = await readSession();
  // End the SSO session at the backend too, so the token is dead even if
  // the cookie were copied. Signing out here goes ahead either way. Only an
  // Enterprise backend makes SSO sessions.
  if (session?.kind === "sso") {
    await callWithKey(session.apiKey, "/v1/sso/sign-out", { method: "POST" }).catch(() => null);
  }
  if (session?.kind === "passkey") {
    await callWithKey(session.apiKey, "/v1/people/sign-out", { method: "POST" }).catch(() => null);
  }
  await clearSession();
  redirect("/login");
}

async function actor(): Promise<string> {
  const session = await readSession();
  if (!session) redirect("/login");
  return session.actor;
}

export async function resolveApproval(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  const approve = form.get("decision") === "approve";
  const note = String(form.get("note") ?? "").trim() || undefined;
  try {
    await api.resolveApproval(id, approve, by, note);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function setKillSwitch(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const on = form.get("on") === "true";
  const reason = String(form.get("reason") ?? "").trim() || undefined;
  try {
    await api.setKillSwitch(on, by, reason);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function setAgentStatus(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const key = String(form.get("key") ?? "");
  const status = String(form.get("status") ?? "") as Agent["status"];
  if (!["active", "paused", "killed"].includes(status)) return { error: "Unknown status." };
  try {
    await api.setAgentStatus(key, status, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export interface AddAgentState {
  error?: string;
  // The agent just registered, so the page can say what to do next.
  added?: string;
}

// Registers an agent, from the form on the Agents page. An empty limit
// means none. The daily cap is typed in dollars and sent in cents.
export async function addAgent(_prev: AddAgentState, form: FormData): Promise<AddAgentState> {
  await actor();
  const key = String(form.get("key") ?? "").trim();
  if (!AGENT_NAME.test(key) || key.length > 120) {
    return {
      error: "Name the agent with lowercase letters, digits, - and _, such as support-bot.",
    };
  }
  const name = String(form.get("name") ?? "").trim() || key;
  if (name.length > 200) return { error: "The description is longer than 200 characters." };
  const cap = wholeOrNull(form.get("daily_cap"), 100);
  const rate = wholeOrNull(form.get("rate"));
  if (cap === undefined || rate === undefined) {
    return { error: "Use numbers of zero or more, or leave a limit empty for none." };
  }
  if (rate === 0) return { error: "Actions a minute starts at 1. Leave it empty for no limit." };
  try {
    await api.registerAgent({
      key,
      name,
      ...(cap === null ? {} : { daily_spend_cap_minor: cap }),
      ...(rate === null ? {} : { rate_per_minute: rate }),
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      return { error: `An agent called ${key} is already registered.` };
    }
    return { error: message(err) };
  }
  refresh();
  return { added: key };
}

export interface SampleState {
  error?: string;
  // What the live policy answers for each sample, without recording it.
  results?: { amountMinor: number; outcome: string; reasons: string[] }[];
}

// Asks the simulator what the live policy would answer for three sample
// refunds: $40, $480 and $900. For a person who has no agent code yet.
// Nothing is recorded and no limit is applied.
export async function trySamples(_prev: SampleState, form: FormData): Promise<SampleState> {
  await actor();
  const agent = String(form.get("agent") ?? "").trim() || "support-bot";
  try {
    const results = [];
    for (const amountMinor of [4000, 48000, 90000]) {
      const { live } = await api.simulate({
        agent,
        tool: "refund",
        params: { order_id: "sample", amount_minor: amountMinor, currency: "USD" },
        dry_run_supported: false,
        spent_today_minor: 0,
      });
      if (!live) return { error: "No policy is live yet. Make one live first." };
      results.push({ amountMinor, outcome: live.outcome, reasons: live.reasons });
    }
    return { results };
  } catch (err) {
    return { error: message(err) };
  }
}

// Stops one run, from the button on the run's page. The backend checks the
// role again and records who stopped it.
export async function stopRun(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  const reason = String(form.get("reason") ?? "").trim() || undefined;
  try {
    await api.stopRun(id, by, reason);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// A whole number from a form field, or null when it is left empty.
function wholeOrNull(value: FormDataEntryValue | null, scale = 1): number | null | undefined {
  const text = String(value ?? "").trim();
  if (text === "") return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * scale);
}

// Saves the budget for each run of one agent, from the Agents page. An empty
// field means no limit. Spend is typed in dollars and sent in cents.
export async function saveRunBudget(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const key = String(form.get("key") ?? "");
  const maxActions = wholeOrNull(form.get("max_actions"));
  const maxSpendMinor = wholeOrNull(form.get("max_spend"), 100);
  const maxMinutes = wholeOrNull(form.get("max_minutes"));
  if (maxActions === undefined || maxSpendMinor === undefined || maxMinutes === undefined) {
    return { error: "Use numbers of zero or more, or leave a field empty for no limit." };
  }
  if (maxActions === 0 || maxMinutes === 0) {
    return { error: "Actions and minutes start at 1. Leave a field empty for no limit." };
  }
  try {
    await api.setRunBudget(key, { maxActions, maxSpendMinor, maxMinutes }, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export interface TraceSettingsState {
  error?: string;
  // What the last save came to. `deleted` counts the texts removed by
  // turning storing off.
  saved?: { mode: TraceContentMode; days: number; deleted: number };
}

// Turns storing the text of traces on or off, or changes how long it is
// kept. Turning it off deletes every kept text at once, so the form asks
// first.
export async function saveTraceSettings(
  _prev: TraceSettingsState,
  form: FormData,
): Promise<TraceSettingsState> {
  const by = await actor();
  const mode = String(form.get("mode") ?? "");
  if (mode !== "none" && mode !== "store") return { error: "Unknown setting." };
  const days = Number(form.get("days") ?? 7);
  if (!Number.isSafeInteger(days) || days < 1 || days > 30) {
    return { error: "Days must be a whole number from 1 to 30." };
  }
  let saved;
  try {
    saved = await api.setTraceSettings(mode, days, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {
    saved: {
      mode: saved.contentMode,
      days: saved.contentRetentionDays,
      deleted: saved.deleted ?? 0,
    },
  };
}

// Closes an alert. The same thing happening again opens a new one.
export async function resolveAlert(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  try {
    await api.resolveAlert(id, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export interface AlertRulesState {
  error?: string;
  saved?: boolean;
}

// Saves every alert rule at once, from the rules form. A checkbox that is
// not ticked is not sent, so a kind with no "on" field is turned off. The
// backend checks the numbers and refuses one out of range.
export async function saveAlertRules(
  _prev: AlertRulesState,
  form: FormData,
): Promise<AlertRulesState> {
  const by = await actor();
  const rules: Partial<AlertRules> = {};
  for (const kind of ALERT_KINDS) {
    const rule: AlertRule = { enabled: form.get(`${kind}.enabled`) === "on" };
    for (const field of ["threshold", "window_minutes"] as const) {
      const raw = form.get(`${kind}.${field}`);
      if (raw === null || raw === "") continue;
      const n = Number(raw);
      if (!Number.isSafeInteger(n)) return { error: "Numbers must be whole numbers." };
      rule[field] = n;
    }
    rules[kind] = rule;
  }
  try {
    await api.setAlertRules(rules, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return { saved: true };
}

export interface AlertEmailState {
  error?: string;
  saved?: boolean;
}

// Saves whether alerts are emailed and to whom, from the form on the Alerts
// page. Addresses come as one field, split on commas, spaces and new lines.
// The backend checks each address and the role again.
export async function saveAlertEmail(
  _prev: AlertEmailState,
  form: FormData,
): Promise<AlertEmailState> {
  const by = await actor();
  const addresses = String(form.get("addresses") ?? "")
    .split(/[\s,;]+/)
    .map((a) => a.trim())
    .filter(Boolean);
  if (addresses.length > MAX_ALERT_ADDRESSES) {
    return { error: `At most ${MAX_ALERT_ADDRESSES} addresses.` };
  }
  try {
    await api.setAlertEmail(form.get("enabled") === "on", addresses, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return { saved: true };
}

// Saves whether a held action is emailed and to whom, from the form on the
// Approvals page. Addresses come as one field, split on commas, spaces and
// new lines. The backend checks each address and the role again.
export async function saveApprovalEmail(
  _prev: AlertEmailState,
  form: FormData,
): Promise<AlertEmailState> {
  const by = await actor();
  const addresses = String(form.get("addresses") ?? "")
    .split(/[\s,;]+/)
    .map((a) => a.trim())
    .filter(Boolean);
  if (addresses.length > MAX_APPROVAL_ADDRESSES) {
    return { error: `At most ${MAX_APPROVAL_ADDRESSES} addresses.` };
  }
  try {
    await api.setApprovalEmail(form.get("enabled") === "on", addresses, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return { saved: true };
}

export interface ReplayState {
  error?: string;
  result?: ReplayResult;
}

// Replays a draft, or a stored version, against the actions of the last
// days. Reads the decision log and records nothing.
export async function replayPolicy(_prev: ReplayState, form: FormData): Promise<ReplayState> {
  await actor();
  const days = Number(form.get("days") ?? 7);
  if (!Number.isSafeInteger(days) || days < 1 || days > 90) {
    return { error: "Days must be a whole number from 1 to 90." };
  }
  const agent = String(form.get("agent") ?? "").trim() || undefined;
  const tool = String(form.get("tool") ?? "").trim() || undefined;
  const version = form.get("version");
  const source = String(form.get("source") ?? "");
  if (version === null && !source.trim()) return { error: "There is no policy text to replay." };
  try {
    const result = await api.replayPolicy(
      version === null
        ? { source, days, agent, tool }
        : { version: Number(version), days, agent, tool },
    );
    return { result };
  } catch (err) {
    return { error: message(err) };
  }
}

export interface SimulateState {
  error?: string;
  result?: SimulateResult;
}

// Tries one request against the draft in the editor and the live policy.
// Nothing is recorded.
export async function simulatePolicy(_prev: SimulateState, form: FormData): Promise<SimulateState> {
  await actor();
  const source = String(form.get("source") ?? "");
  const agent = String(form.get("agent") ?? "").trim();
  const tool = String(form.get("tool") ?? "").trim();
  if (!agent || !tool) return { error: "Enter an agent and a tool." };

  let params: unknown;
  try {
    params = JSON.parse(String(form.get("params") ?? "{}"));
  } catch {
    return { error: 'Params must be valid JSON, for example {"amount_minor": 48000}.' };
  }
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return { error: "Params must be a JSON object." };
  }
  const spent = Number(form.get("spent") ?? 0);
  if (!Number.isSafeInteger(spent) || spent < 0) {
    return { error: "Spent today must be a whole number of minor units, zero or more." };
  }

  try {
    const result = await api.simulate({
      source: source.trim() ? source : undefined,
      agent,
      tool,
      params: params as Record<string, unknown>,
      dry_run_supported: form.get("dryRun") === "on",
      spent_today_minor: spent,
    });
    return { result };
  } catch (err) {
    return { error: message(err) };
  }
}

// Stores the draft as a new version. It is not live until someone makes it so.
export async function savePolicy(_prev: ActionState, form: FormData): Promise<ActionState> {
  await actor();
  const source = String(form.get("source") ?? "");
  const note = String(form.get("note") ?? "").trim() || undefined;
  if (!source.trim()) return { error: "The policy is empty." };

  let version: number;
  try {
    version = (await api.createPolicy(source, note)).version;
  } catch (err) {
    return { error: message(err) };
  }
  redirect(`/policies/${version}`);
}

export async function activatePolicy(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const version = Number(form.get("version"));
  if (!Number.isSafeInteger(version)) return { error: "Unknown version." };
  try {
    await api.activatePolicy(version, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Scores every agent now and saves each score with its inputs.
export async function saveScores(_prev: ActionState, form: FormData): Promise<ActionState> {
  await actor();
  const days = Number(form.get("windowDays") ?? 30);
  try {
    await api.saveScores(Number.isSafeInteger(days) && days > 0 ? days : 30);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export interface KeyState {
  error?: string;
  // The new key. Shown once on the page that made it, then gone: only its
  // hash is kept.
  created?: { key: string; prefix: string; name: string; role: KeyRole };
}

const AGENT_KEY = /^[a-z0-9][a-z0-9_-]*$/;

// Makes an agent, admin or gateway key. A gateway key needs the agents it
// may act for.
export async function createKey(_prev: KeyState, form: FormData): Promise<KeyState> {
  const by = await actor();
  const name = String(form.get("name") ?? "").trim();
  const role = String(form.get("role") ?? "agent");
  if (!name) return { error: "Give the key a name, so it can be told apart later." };
  if (name.length > 200) return { error: "The name is longer than 200 characters." };
  if (role !== "agent" && role !== "admin" && role !== "gateway" && role !== "feed") {
    return { error: "Unknown role." };
  }
  try {
    if (role === "gateway") {
      const agents = String(form.get("agents") ?? "")
        .split(/[\s,]+/)
        .map((a) => a.trim())
        .filter(Boolean);
      if (agents.length === 0) return { error: "A gateway key needs at least one agent." };
      if (!agents.every((a) => AGENT_KEY.test(a))) {
        return { error: "Agents are lowercase letters, digits, - and _, separated by commas." };
      }
      const made = await api.createGatewayKey(name, agents);
      refresh();
      return { created: { key: made.key, prefix: made.prefix, name, role } };
    }
    // An agent key is made for one agent, which it then cannot step outside
    // of. Left empty, it may name any agent, where the organisation allows.
    const agent = role === "agent" ? String(form.get("agent") ?? "").trim() : "";
    if (agent && !AGENT_KEY.test(agent)) {
      return { error: "Choose the agent this key is for." };
    }
    const made = await api.createKey(name, role, by, agent ? [agent] : undefined);
    refresh();
    return { created: { key: made.key, prefix: made.prefix, name, role } };
  } catch (err) {
    if (err instanceof ApiError && err.code === "sso_required") {
      return { error: "Your organisation requires SSO. Sign in with SSO to make keys." };
    }
    if (err instanceof ApiError && err.code === "person_required") {
      return { error: "Sign in with your passkey to make keys. An admin key cannot make more." };
    }
    return { error: message(err) };
  }
}

// Turns "only accept agent keys bound to an agent" on or off. On, every
// agent key bound to no agent stops working at once, so the page asks first.
export async function setBoundKeysOnly(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  try {
    await api.setBindingRule(form.get("on") === "true", by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// The cover programme (ADR 0052). The backend decides who may join and
// reads the record against a claim; these only carry the request.
export async function enrolInProgramme(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  if (form.get("accept") !== "on") return { error: "Tick the box to accept the terms." };
  try {
    await api.enrolInProgramme(String(form.get("version") ?? ""), by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function leaveProgramme(): Promise<ActionState> {
  const by = await actor();
  try {
    await api.leaveProgramme(by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function claimUnderProgramme(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const by = await actor();
  const incident = String(form.get("incident") ?? "");
  const amount = Number(String(form.get("amount") ?? "").trim());
  if (!incident) return { error: "Choose the incident the claim is about." };
  if (!Number.isFinite(amount) || amount <= 0) return { error: "Enter the amount as a number." };
  try {
    // Typed in whole units with decimals; stored in minor units.
    await api.claimUnderProgramme(incident, Math.round(amount * 100), by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function withdrawProgrammeClaim(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const by = await actor();
  try {
    await api.withdrawProgrammeClaim(String(form.get("id") ?? ""), by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Billing (ADR 0051). Sends the person to Stripe's own page. The link
// comes from our backend, and is followed only if it is Stripe's.
export async function openBilling(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  let url: string;
  try {
    url = (await api.billingLink(form.get("kind") === "portal" ? "portal" : "checkout", by)).url;
  } catch (err) {
    return { error: message(err) };
  }
  let host = "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") host = parsed.hostname;
  } catch {
    host = "";
  }
  if (host !== "stripe.com" && !host.endsWith(".stripe.com")) {
    return { error: "The payment page's address was not Stripe's. Nothing was opened." };
  }
  redirect(url);
}

// Incidents (ADR 0050). The backend checks each id belongs to this
// organisation; these only carry the request.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function openIncident(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const title = String(form.get("title") ?? "").trim();
  const summary = String(form.get("summary") ?? "").trim();
  const decision = String(form.get("decision") ?? "").trim();
  if (title.length < 3) return { error: "Say in a few words what went wrong." };
  if (decision && !UUID.test(decision)) {
    return { error: "That is not a decision's id. Copy it from the Decisions page." };
  }
  let id: string;
  try {
    id = (await api.openIncident(title, summary || undefined, decision ? [decision] : [], by)).id;
  } catch (err) {
    return { error: message(err) };
  }
  redirect(`/incidents/${id}`);
}

export async function addIncidentItem(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  const kind = String(form.get("kind") ?? "");
  const text = String(form.get("text") ?? "").trim();
  let item: Record<string, unknown>;
  if (kind === "note") {
    if (!text) return { error: "Write the note." };
    item = { kind, text };
  } else if (kind === "cost") {
    const amount = Number(String(form.get("amount") ?? "").trim());
    const currency = String(form.get("currency") ?? "")
      .trim()
      .toUpperCase();
    if (!Number.isFinite(amount) || amount < 0) return { error: "Enter the amount as a number." };
    if (!/^[A-Z]{3,8}$/.test(currency)) return { error: "Enter the currency, such as USD." };
    item = {
      kind,
      cost_kind: String(form.get("cost_kind") ?? "other"),
      // Typed in whole units with decimals; stored in minor units.
      amount_minor: Math.round(amount * 100),
      currency,
      text: text || undefined,
    };
  } else if (kind === "decision" || kind === "loss") {
    const ref = String(form.get("ref") ?? "").trim();
    if (!UUID.test(ref)) return { error: `That is not a ${kind}'s id.` };
    item = kind === "decision" ? { kind, decision_id: ref } : { kind, loss_id: ref };
  } else {
    return { error: "Choose what to add." };
  }
  try {
    await api.addIncidentItem(id, item, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function setIncidentStatus(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  try {
    await api.setIncidentStatus(
      String(form.get("id") ?? ""),
      form.get("to") === "reopen" ? "reopen" : "close",
      by,
    );
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Riskbound Certified (ADR 0049). The backend checks the standard again
// and refuses anything it does not allow: these only carry the request.
export async function issueCertificate(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const name = String(form.get("name") ?? "").trim();
  if (name.length < 2) return { error: "Enter the name to put on the certificate." };
  try {
    await api.issueCertificate(name, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function listCertificate(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  try {
    await api.listCertificate(form.get("on") === "true", by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function withdrawCertificate(): Promise<ActionState> {
  await actor();
  try {
    await api.withdrawCertificate();
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Sets what a tool exposes, or takes the setting away (ADR 0047). An admin
// setting wins over what the agent's code states and over the tool's name.
const EXPOSURE = ["customer", "public", "money", "data"] as const;
export async function setToolExposure(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const tool = String(form.get("tool") ?? "").trim();
  if (!tool) return { error: "Name the tool." };
  const kinds = form.get("clear") === "true" ? null : EXPOSURE.filter((k) => form.get(k) === "on");
  try {
    await api.setToolExposure(tool, kinds, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Runs the attack test now. It asks the policy and reads settings; it
// changes nothing.
export async function runAttackTest(): Promise<ActionState> {
  const by = await actor();
  try {
    await api.runAttackTest(by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Shows one report to anyone who holds its link, under a name, or takes it
// down again.
export async function publishAttackTest(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  const name = String(form.get("name") ?? "").trim();
  if (!id) return { error: "Unknown report." };
  try {
    if (form.get("unpublish") === "true") await api.unpublishAttackTest(id);
    else {
      if (name.length < 2) return { error: "Give the name to show with the report." };
      await api.publishAttackTest(id, name, by);
    }
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Puts the published report in the public list, or takes it out.
export async function listAttackTest(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  if (!id) return { error: "Unknown report." };
  try {
    await api.listAttackTest(id, form.get("on") === "true", by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Turns "approved tools only" on or off. On, the gateway stops offering
// every tool that is not approved, so the page asks first.
export async function setApprovedToolsOnly(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const by = await actor();
  try {
    await api.setToolsRule(form.get("on") === "true", by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Approves one tool, or every tool of one agent and server, as last seen.
export async function approveTools(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const agent = String(form.get("agent") ?? "");
  const server = String(form.get("server") ?? "");
  const tool = String(form.get("tool") ?? "");
  if (!agent || !server) return { error: "Unknown tool." };
  try {
    await api.approveTools(agent, server, by, tool ? [tool] : undefined);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function revokeKey(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  if (!id) return { error: "Unknown key." };
  try {
    await api.revokeKey(id, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// First-run setup, step two: registers the agent from the refunds use case,
// if it is not there yet, and makes an agent key for its code.
export async function setupAgentKey(_prev: KeyState, form: FormData): Promise<KeyState> {
  const by = await actor();
  const agent = String(form.get("agent") ?? "").trim();
  if (!AGENT_KEY.test(agent) || agent.length > 120) {
    return { error: "Name the agent with lowercase letters, digits, - and _." };
  }
  try {
    try {
      // The limits from docs/use-case-refunds.md: $2,000 a day, 30 a minute.
      await api.registerAgent({
        key: agent,
        name: agent,
        daily_spend_cap_minor: 200_000,
        rate_per_minute: 30,
      });
    } catch (err) {
      // Already registered is fine: the key is what this step makes.
      if (!(err instanceof ApiError && err.status === 409)) throw err;
    }
    const name = `${agent} key (first-run setup)`;
    // Bound to the agent it is made for.
    const made = await api.createKey(name, "agent", by, [agent]);
    // Every agent key so far is bound, so only bound keys are accepted from
    // here on: an agent's name is then proven by its key. Left alone where
    // an unbound key exists, which this rule would stop working. An admin
    // can turn it off on the Keys page.
    try {
      const rule = await api.bindingRule();
      if (rule && !rule.boundOnly && rule.unboundKeys === 0) {
        await api.setBindingRule(true, by);
      }
    } catch {
      // The key is made either way. The Keys page shows the rule.
    }
    refresh();
    return { created: { key: made.key, prefix: made.prefix, name, role: "agent" } };
  } catch (err) {
    return { error: message(err) };
  }
}

// First-run setup, step three: stores the refunds policy and makes it live.
export async function loadStarterPolicy(): Promise<ActionState> {
  const by = await actor();
  try {
    const { version } = await api.createPolicy(
      STARTER_POLICY,
      "Starter policy: refunds (first-run setup)",
    );
    await api.activatePolicy(version, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}
