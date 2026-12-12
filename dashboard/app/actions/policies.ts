"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/app/actions";
import { actor, message, run } from "@/lib/action-helpers";
import { api } from "@/lib/api";
import { STARTER_POLICY } from "@/lib/policy-template";
import type { ReplayResult, SimulateResult } from "@/lib/types";

// Policies: trying, replaying, storing and making one live. Every action
// re-checks the session itself.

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
  return run(() => api.activatePolicy(version, by));
}

// First-run setup, step three: stores the refunds policy and makes it live.
export async function loadStarterPolicy(): Promise<ActionState> {
  const by = await actor();
  return run(async () => {
    const { version } = await api.createPolicy(
      STARTER_POLICY,
      "Starter policy: refunds (first-run setup)",
    );
    await api.activatePolicy(version, by);
  });
}
