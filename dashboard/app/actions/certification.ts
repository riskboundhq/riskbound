"use server";

import type { ActionState } from "@/app/actions";
import { actor, run } from "@/lib/action-helpers";
import { api } from "@/lib/api";

// Riskbound Certified (ADR 0049). The backend checks the standard again
// and refuses anything it does not allow: these only carry the request.
// Every action re-checks the session itself.

export async function issueCertificate(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const name = String(form.get("name") ?? "").trim();
  if (name.length < 2) return { error: "Enter the name to put on the certificate." };
  return run(() => api.issueCertificate(name, by));
}

export async function listCertificate(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  return run(() => api.listCertificate(form.get("on") === "true", by));
}

export async function withdrawCertificate(): Promise<ActionState> {
  await actor();
  return run(() => api.withdrawCertificate());
}
