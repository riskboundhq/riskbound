"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/app/actions";
import { actor, message, run } from "@/lib/action-helpers";
import { api } from "@/lib/api";
import { UUID, parseMinor } from "@/lib/parse";

// Incidents (ADR 0050). The backend checks each id belongs to this
// organisation; these only carry the request. Every action re-checks the
// session itself.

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
    // Typed in whole units with decimals; stored in minor units.
    const amountMinor = parseMinor(String(form.get("amount") ?? ""));
    const currency = String(form.get("currency") ?? "")
      .trim()
      .toUpperCase();
    if (amountMinor === null) return { error: "Enter the amount as a number." };
    if (!/^[A-Z]{3,8}$/.test(currency)) return { error: "Enter the currency, such as USD." };
    item = {
      kind,
      cost_kind: String(form.get("cost_kind") ?? "other"),
      amount_minor: amountMinor,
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
  return run(() => api.addIncidentItem(id, item, by));
}

export async function setIncidentStatus(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  return run(() =>
    api.setIncidentStatus(
      String(form.get("id") ?? ""),
      form.get("to") === "reopen" ? "reopen" : "close",
      by,
    ),
  );
}
