"use server";

import type { ActionState } from "@/app/actions";
import { actor, run } from "@/lib/action-helpers";
import { api } from "@/lib/api";

// The attack test and its public report. Every action re-checks the session
// itself.

// Runs the attack test now. It asks the policy and reads settings; it
// changes nothing.
export async function runAttackTest(): Promise<ActionState> {
  const by = await actor();
  return run(() => api.runAttackTest(by));
}

// Shows one report to anyone who holds its link, under a name, or takes it
// down again.
export async function publishAttackTest(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  const name = String(form.get("name") ?? "").trim();
  if (!id) return { error: "Unknown report." };
  if (form.get("unpublish") === "true") return run(() => api.unpublishAttackTest(id));
  if (name.length < 2) return { error: "Give the name to show with the report." };
  return run(() => api.publishAttackTest(id, name, by));
}

// Puts the published report in the public list, or takes it out.
export async function listAttackTest(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  if (!id) return { error: "Unknown report." };
  return run(() => api.listAttackTest(id, form.get("on") === "true", by));
}
