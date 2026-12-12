"use server";

import { refresh } from "next/cache";
import type { ActionState } from "@/app/actions";
import { actor, message, run } from "@/lib/action-helpers";
import { api } from "@/lib/api";
import {
  ALERT_KINDS,
  MAX_ALERT_ADDRESSES,
  MAX_APPROVAL_ADDRESSES,
  type AlertRule,
  type AlertRules,
} from "@/lib/types";

// Alerts, their rules, and who is emailed about an alert or a held action.
// Every action re-checks the session itself.

// Closes an alert. The same thing happening again opens a new one.
export async function resolveAlert(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  return run(() => api.resolveAlert(id, by));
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

// Saves whether an email is sent and to whom. Addresses come as one field,
// split on commas, spaces and new lines. The backend checks each address
// and the role again.
async function saveEmail(
  form: FormData,
  most: number,
  save: (enabled: boolean, addresses: string[], by: string) => Promise<unknown>,
): Promise<AlertEmailState> {
  const by = await actor();
  const addresses = String(form.get("addresses") ?? "")
    .split(/[\s,;]+/)
    .map((a) => a.trim())
    .filter(Boolean);
  if (addresses.length > most) return { error: `At most ${most} addresses.` };
  try {
    await save(form.get("enabled") === "on", addresses, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return { saved: true };
}

// Who is emailed when an alert opens, from the form on the Alerts page.
export async function saveAlertEmail(
  _prev: AlertEmailState,
  form: FormData,
): Promise<AlertEmailState> {
  return saveEmail(form, MAX_ALERT_ADDRESSES, api.setAlertEmail);
}

// Who is emailed when an action waits for a person, from the form on the
// Approvals page.
export async function saveApprovalEmail(
  _prev: AlertEmailState,
  form: FormData,
): Promise<AlertEmailState> {
  return saveEmail(form, MAX_APPROVAL_ADDRESSES, api.setApprovalEmail);
}
