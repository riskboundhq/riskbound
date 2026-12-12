"use server";

import { refresh } from "next/cache";
import type { ActionState } from "@/app/actions";
import { actor, message, run } from "@/lib/action-helpers";
import { ApiError, api } from "@/lib/api";
import { AGENT_NAME } from "@/lib/parse";
import type { KeyRole } from "@/lib/types";

// API keys and the rule on which agent keys are accepted. Every action
// re-checks the session itself.

export interface KeyState {
  error?: string;
  // The new key. Shown once on the page that made it, then gone: only its
  // hash is kept.
  created?: { key: string; prefix: string; name: string; role: KeyRole };
}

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
      if (!agents.every((a) => AGENT_NAME.test(a))) {
        return { error: "Agents are lowercase letters, digits, - and _, separated by commas." };
      }
      const made = await api.createGatewayKey(name, agents);
      refresh();
      return { created: { key: made.key, prefix: made.prefix, name, role } };
    }
    // An agent key is made for one agent, which it then cannot step outside
    // of. Left empty, it may name any agent, where the organisation allows.
    const agent = role === "agent" ? String(form.get("agent") ?? "").trim() : "";
    if (agent && !AGENT_NAME.test(agent)) {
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
  return run(() => api.setBindingRule(form.get("on") === "true", by));
}

export async function revokeKey(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  if (!id) return { error: "Unknown key." };
  return run(() => api.revokeKey(id, by));
}

// First-run setup, step two: registers the agent from the refunds use case,
// if it is not there yet, and makes an agent key for its code.
export async function setupAgentKey(_prev: KeyState, form: FormData): Promise<KeyState> {
  const by = await actor();
  const agent = String(form.get("agent") ?? "").trim();
  if (!AGENT_NAME.test(agent) || agent.length > 120) {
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
