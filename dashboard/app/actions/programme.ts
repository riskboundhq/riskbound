"use server";

import type { ActionState } from "@/app/actions";
import { actor, run } from "@/lib/action-helpers";
import { api } from "@/lib/api";
import { parseMinor } from "@/lib/parse";

// The cover programme (ADR 0052). The backend decides who may join and
// reads the record against a claim; these only carry the request. Every
// action re-checks the session itself.

export async function enrolInProgramme(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  if (form.get("accept") !== "on") return { error: "Tick the box to accept the terms." };
  return run(() => api.enrolInProgramme(String(form.get("version") ?? ""), by));
}

export async function leaveProgramme(): Promise<ActionState> {
  const by = await actor();
  return run(() => api.leaveProgramme(by));
}

export async function claimUnderProgramme(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const by = await actor();
  const incident = String(form.get("incident") ?? "");
  // Typed in whole units with decimals; stored in minor units.
  const amountMinor = parseMinor(String(form.get("amount") ?? ""));
  if (!incident) return { error: "Choose the incident the claim is about." };
  if (amountMinor === null || amountMinor <= 0) return { error: "Enter the amount as a number." };
  return run(() => api.claimUnderProgramme(incident, amountMinor, by));
}

export async function withdrawProgrammeClaim(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const by = await actor();
  return run(() => api.withdrawProgrammeClaim(String(form.get("id") ?? ""), by));
}
