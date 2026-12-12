"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { ApiError, api, callWithKey } from "@/lib/api";
import { toRole, type Role } from "@/lib/roles";
import { readSession, writeSession } from "@/lib/session";
import type { AttackTestLevel, PersonLink, RequirementRules, RequirementsCheck } from "@/lib/types";

// People who sign in to the dashboard as themselves, with a passkey
// (ADR 0040). The backend hands out each challenge, checks each answer and
// opens the session. These actions only carry messages between the browser
// and the backend, and keep the session token in the cookie.
//
// Every action re-checks the session itself where one is needed. Actions
// can be called directly with a POST, so the page that shows the button
// proves nothing.

export interface PeopleState {
  error?: string;
  // What a check of one of your agents against published requirements found.
  check?: RequirementsCheck;
  saved?: boolean;
  // A link just made, shown once when it was not emailed.
  link?: PersonLink & { name: string };
}

const UNREACHABLE = "Riskbound could not be reached. Try again.";
const message = (err: unknown) => (err instanceof ApiError ? err.message : UNREACHABLE);

interface Opened {
  token: string;
  expiresAt: string;
  person: { email: string; name: string; role: string };
}

async function keep(opened: Opened): Promise<void> {
  const { name, email } = opened.person;
  await writeSession(
    opened.token,
    name && email ? `${name} <${email}>` : email || name,
    "passkey",
    new Date(opened.expiresAt).getTime(),
    toRole(opened.person.role),
  );
}

type Options = { options: Record<string, unknown> } | { error: string };

// ---- Signing in. No session yet.

export async function passkeySignInOptions(): Promise<Options> {
  try {
    return {
      options: await callWithKey<Record<string, unknown>>(null, "/v1/people/sign-in/options", {
        method: "POST",
      }),
    };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function passkeySignIn(response: unknown): Promise<{ error: string }> {
  try {
    await keep(
      await callWithKey<Opened>(null, "/v1/people/sign-in", {
        method: "POST",
        body: { response },
      }),
    );
  } catch (err) {
    return { error: message(err) };
  }
  redirect("/");
}

// ---- A password, beside a passkey (ADR 0046).

export interface PasswordState {
  error?: string;
  // The address just tried, so the form keeps it after a refusal.
  email?: string;
  done?: boolean;
}

const MIN = 12;
const tooShort = `Use at least ${MIN} characters. A few words you can remember work well.`;

// Signs a person in with their address and password. The backend checks
// both and says the same thing whatever was wrong.
export async function passwordSignIn(_prev: PasswordState, form: FormData): Promise<PasswordState> {
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !password) return { error: "Enter your email address and password.", email };
  try {
    await keep(
      await callWithKey<Opened>(null, "/v1/people/sign-in/password", {
        method: "POST",
        body: { email, password },
      }),
    );
  } catch (err) {
    return { error: message(err), email };
  }
  redirect("/");
}

// Uses a link to set a password, and signs the person in.
export async function joinWithPassword(
  _prev: PasswordState,
  form: FormData,
): Promise<PasswordState> {
  const linkToken = String(form.get("token") ?? "");
  const password = String(form.get("password") ?? "");
  if (password.length < MIN) return { error: tooShort };
  if (password !== String(form.get("again") ?? "")) {
    return { error: "The two passwords are not the same." };
  }
  try {
    await keep(
      await callWithKey<Opened>(null, "/v1/people/links/password", {
        method: "POST",
        body: { link_token: linkToken, password },
      }),
    );
  } catch (err) {
    return { error: message(err) };
  }
  redirect("/");
}

// Asks for a new link by email. The answer is the same for every address,
// so this page cannot be used to find out who is here.
export async function forgotPassword(_prev: PasswordState, form: FormData): Promise<PasswordState> {
  const email = String(form.get("email") ?? "").trim();
  if (!email) return { error: "Enter your email address." };
  try {
    await callWithKey<void>(null, "/v1/people/password/forgot", {
      method: "POST",
      body: { email },
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 400) {
      return { error: "That does not look like an email address.", email };
    }
    return { error: UNREACHABLE, email };
  }
  return { done: true, email };
}

// A signed-in person sets or changes their own password.
export async function setMyPassword(_prev: PasswordState, form: FormData): Promise<PasswordState> {
  const session = await readSession();
  if (session?.kind !== "passkey") return { error: "Sign in as yourself first." };
  const current = String(form.get("current") ?? "");
  const password = String(form.get("password") ?? "");
  if (password.length < MIN) return { error: tooShort };
  if (password !== String(form.get("again") ?? "")) {
    return { error: "The two passwords are not the same." };
  }
  try {
    await api.setMyPassword(password, current || undefined);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return { done: true };
}

// ---- Adding a first passkey from a link.

export async function joinOptions(linkToken: string): Promise<Options> {
  try {
    return {
      options: await callWithKey<Record<string, unknown>>(
        null,
        "/v1/people/links/passkey-options",
        { method: "POST", body: { link_token: linkToken } },
      ),
    };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function joinWithPasskey(
  linkToken: string,
  response: unknown,
  label: string,
): Promise<{ error: string }> {
  try {
    await keep(
      await callWithKey<Opened>(null, "/v1/people/links/passkeys", {
        method: "POST",
        body: { link_token: linkToken, response, label },
      }),
    );
  } catch (err) {
    return { error: message(err) };
  }
  redirect("/");
}

// ---- A signed-in person's own passkeys.

export async function myPasskeyOptions(): Promise<Options> {
  try {
    return { options: await api.myPasskeyOptions() };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function addMyPasskey(response: unknown, label: string): Promise<{ error?: string }> {
  try {
    await api.addMyPasskey(response, label);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// Removing one of your own passkeys signs you out everywhere, so the next
// page is the sign-in page.
export async function removeMyPasskey(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  try {
    await api.removeMyPasskey(String(form.get("id") ?? ""));
  } catch (err) {
    return { error: message(err) };
  }
  redirect("/login?expired=1");
}

// ---- For admins.

async function actor(): Promise<string> {
  const session = await readSession();
  if (!session) redirect("/login");
  return session.actor;
}

const ROLES: readonly Role[] = ["viewer", "approver", "admin"];
const roleOf = (value: FormDataEntryValue | null): Role | null =>
  ROLES.includes(value as Role) ? (value as Role) : null;

export async function addPerson(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  const email = String(form.get("email") ?? "").trim();
  const name = String(form.get("name") ?? "").trim();
  const role = roleOf(form.get("role"));
  if (!email || !name || !role) return { error: "Enter a name, an email address and a role." };
  try {
    const made = await api.addPerson(email, name, role, by);
    refresh();
    return { link: { ...made.link, name: made.person.name } };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function newPersonLink(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  try {
    const link = await api.newPersonLink(String(form.get("id") ?? ""), by);
    refresh();
    return { link: { ...link, name: String(form.get("name") ?? "") } };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function setPersonRole(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  const role = roleOf(form.get("role"));
  if (!role) return { error: "Choose a role." };
  try {
    await api.setPersonRole(String(form.get("id") ?? ""), role, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function removePerson(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  try {
    await api.removePerson(String(form.get("id") ?? ""), by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function removePasskey(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  try {
    await api.removePasskey(String(form.get("id") ?? ""), by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function setPeopleOnly(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  try {
    await api.setPeopleRule(form.get("on") === "true", by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// ---- Passports (ADR 0041): who this organisation admits.

export async function setPassportAdmission(
  _prev: PeopleState,
  form: FormData,
): Promise<PeopleState> {
  const by = await actor();
  try {
    await api.setPassportAdmission(form.get("mode") === "listed" ? "listed" : "none", by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function admitOrg(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  const orgId = String(form.get("org_id") ?? "").trim();
  const label = String(form.get("label") ?? "").trim();
  if (!/^org_[a-z2-7]{20}$/.test(orgId)) {
    return { error: "That is not an organisation id. It starts with org_ and has 24 characters." };
  }
  if (!label) return { error: "Give the organisation a name you will know it by." };
  try {
    await api.admitOrg(orgId, label, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function removeAdmittedOrg(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  try {
    await api.removeAdmittedOrg(String(form.get("org_id") ?? ""), by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// ---- What a failure cost (ADR 0043).

const LOSS_KINDS = [
  "wrong_amount",
  "wrong_recipient",
  "duplicate",
  "should_not_have_run",
  "unauthorised",
  "data",
  "other",
] as const;

// "12.50" or "1,250" as minor units. Null for anything else.
function toMinor(value: FormDataEntryValue | null): number | null {
  const text = String(value ?? "")
    .trim()
    .replace(/,/g, "");
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) return null;
  return Math.round(Number(text) * 100);
}

export async function recordLoss(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  const decisionId = String(form.get("decision_id") ?? "").trim();
  const agent = String(form.get("agent") ?? "").trim();
  const kind = LOSS_KINDS.find((k) => k === form.get("kind"));
  const amount = toMinor(form.get("amount"));
  const recovered = String(form.get("recovered") ?? "").trim() ? toMinor(form.get("recovered")) : 0;
  const currency = String(form.get("currency") ?? "")
    .trim()
    .toUpperCase();
  const when = String(form.get("occurred_on") ?? "").trim();
  const note = String(form.get("note") ?? "").trim();
  if (!kind) return { error: "Choose what went wrong." };
  if (amount === null) return { error: "Enter the amount lost as a number, such as 120.50." };
  if (recovered === null) return { error: "Enter what came back as a number, or leave it empty." };
  if (recovered > amount) return { error: "What came back cannot be more than what was lost." };
  if (decisionId && !/^[0-9a-f-]{36}$/i.test(decisionId)) {
    return { error: "That is not a decision id. Copy it from the Decisions page." };
  }
  if (!decisionId && !agent) {
    return { error: "Give the decision the loss came from, or choose the agent." };
  }
  if (!decisionId && !/^[A-Z]{3,8}$/.test(currency)) {
    return { error: "Enter the currency, such as USD." };
  }
  if (when && !/^\d{4}-\d{2}-\d{2}$/.test(when)) return { error: "Enter the day it happened." };
  try {
    await api.recordLoss(
      {
        decisionId: decisionId || undefined,
        agent: decisionId ? undefined : agent,
        kind,
        amountMinor: amount,
        recoveredMinor: recovered,
        currency: currency || undefined,
        occurredAt: when ? `${when}T12:00:00.000Z` : undefined,
        note: note || undefined,
      },
      by,
    );
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function updateLoss(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  const status = form.get("status");
  const given = String(form.get("recovered") ?? "").trim();
  const recovered = given ? toMinor(given) : undefined;
  if (recovered === null) return { error: "Enter what came back as a number." };
  try {
    await api.updateLoss(
      id,
      {
        recoveredMinor: recovered,
        status: status === "open" || status === "closed" ? status : undefined,
      },
      by,
    );
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function setBenchmarkOptIn(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  try {
    await api.setBenchmarkOptIn(form.get("on") === "true", by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

// ---- Requirements (ADR 0045): what this organisation asks of an outside
// agent, and a check of its own agent against someone else's.

const LEVELS: readonly AttackTestLevel[] = ["run", "holds", "holds_current"];

function wholeNumber(value: FormDataEntryValue | null, max: number): number | undefined | null {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
}

export async function saveRequirements(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  const by = await actor();
  const on = (name: string) => form.get(name) === "on";
  const level = LEVELS.find((l) => l === form.get("attack_test"));
  const age = wholeNumber(form.get("attack_test_max_age_days"), 730);
  const record = wholeNumber(form.get("min_decisions_30d"), 1_000_000);
  if (age === null)
    return { error: "The age of the attack test is a whole number of days, 1 to 730." };
  if (record === null) return { error: "The number of actions is a whole number, 1 or more." };
  const rules: RequirementRules = {
    ...(on("key_bound") ? { key_bound: true } : {}),
    ...(on("bound_keys_only") ? { bound_keys_only: true } : {}),
    ...(on("approved_tools_only") ? { approved_tools_only: true } : {}),
    ...(on("people_only") ? { people_only: true } : {}),
    ...(on("live_policy") ? { live_policy: true } : {}),
    ...(level ? { attack_test: level } : {}),
    ...(age ? { attack_test_max_age_days: age } : {}),
    ...(record ? { min_decisions_30d: record } : {}),
  };
  try {
    await api.setRequirements(rules, on("enforce"), by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return { saved: true };
}

export async function publishRequirements(
  _prev: PeopleState,
  form: FormData,
): Promise<PeopleState> {
  const by = await actor();
  try {
    if (form.get("unpublish") === "true") await api.unpublishRequirements(by);
    else {
      const name = String(form.get("name") ?? "").trim();
      if (!name) return { error: "Give the name to show with the rules." };
      await api.publishRequirements(name, by);
    }
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}

export async function checkRequirements(_prev: PeopleState, form: FormData): Promise<PeopleState> {
  await actor();
  // The id alone, or the end of a link that carries it.
  const given = String(form.get("id") ?? "").trim();
  const id = /rbq_[A-Za-z0-9_-]{16}/.exec(given)?.[0];
  const agent = String(form.get("agent") ?? "").trim();
  if (!id) return { error: "That is not a requirements id. It starts with rbq_." };
  if (!agent) return { error: "Choose the agent to check." };
  try {
    return { check: await api.checkRequirements(id, agent) };
  } catch (err) {
    return {
      error:
        err instanceof ApiError && err.status === 404
          ? "No published requirements have that id, or that agent is not registered."
          : message(err),
    };
  }
}
