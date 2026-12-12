"use server";

import type { ActionState } from "@/app/actions";
import { actor, run } from "@/lib/action-helpers";
import { api } from "@/lib/api";

// The tools agents are offered: what each exposes, and which are approved.
// Every action re-checks the session itself.

const EXPOSURE = ["customer", "public", "money", "data"] as const;

// Sets what a tool exposes, or takes the setting away (ADR 0047). An admin
// setting wins over what the agent's code states and over the tool's name.
export async function setToolExposure(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const tool = String(form.get("tool") ?? "").trim();
  if (!tool) return { error: "Name the tool." };
  const kinds = form.get("clear") === "true" ? null : EXPOSURE.filter((k) => form.get(k) === "on");
  return run(() => api.setToolExposure(tool, kinds, by));
}

// Turns "approved tools only" on or off. On, the gateway stops offering
// every tool that is not approved, so the page asks first.
export async function setApprovedToolsOnly(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const by = await actor();
  return run(() => api.setToolsRule(form.get("on") === "true", by));
}

// Approves one tool, or every tool of one agent and server, as last seen.
export async function approveTools(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const agent = String(form.get("agent") ?? "");
  const server = String(form.get("server") ?? "");
  const tool = String(form.get("tool") ?? "");
  if (!agent || !server) return { error: "Unknown tool." };
  return run(() => api.approveTools(agent, server, by, tool ? [tool] : undefined));
}
