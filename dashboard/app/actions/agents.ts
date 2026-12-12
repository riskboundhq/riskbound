"use server";

import { refresh } from "next/cache";
import type { ActionState } from "@/app/actions";
import { actor, message, run } from "@/lib/action-helpers";
import { ApiError, api } from "@/lib/api";
import { AGENT_NAME } from "@/lib/parse";
import type { Agent } from "@/lib/types";

// Agents: their status, their limits and their scores. Every action
// re-checks the session itself.

export async function setAgentStatus(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const key = String(form.get("key") ?? "");
  const status = String(form.get("status") ?? "") as Agent["status"];
  if (!["active", "paused", "killed"].includes(status)) return { error: "Unknown status." };
  return run(() => api.setAgentStatus(key, status, by));
}

export interface AddAgentState {
  error?: string;
  // The agent just registered, so the page can say what to do next.
  added?: string;
}

// A whole number from a form field, or null when it is left empty.
function wholeOrNull(value: FormDataEntryValue | null, scale = 1): number | null | undefined {
  const text = String(value ?? "").trim();
  if (text === "") return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * scale);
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
  return run(() => api.setRunBudget(key, { maxActions, maxSpendMinor, maxMinutes }, by));
}

// Scores every agent now and saves each score with its inputs.
export async function saveScores(_prev: ActionState, form: FormData): Promise<ActionState> {
  await actor();
  const days = Number(form.get("windowDays") ?? 30);
  return run(() => api.saveScores(Number.isSafeInteger(days) && days > 0 ? days : 30));
}
