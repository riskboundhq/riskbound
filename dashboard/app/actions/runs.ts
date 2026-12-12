"use server";

import { refresh } from "next/cache";
import type { ActionState } from "@/app/actions";
import { actor, message, run } from "@/lib/action-helpers";
import { api } from "@/lib/api";
import type { TraceContentMode } from "@/lib/types";

// Runs and the text kept for their traces. Every action re-checks the
// session itself.

// Stops one run, from the button on the run's page. The backend checks the
// role again and records who stopped it.
export async function stopRun(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  const reason = String(form.get("reason") ?? "").trim() || undefined;
  return run(() => api.stopRun(id, by, reason));
}

export interface TraceSettingsState {
  error?: string;
  // What the last save came to. `deleted` counts the texts removed by
  // turning storing off.
  saved?: { mode: TraceContentMode; days: number; deleted: number };
}

// Turns storing the text of traces on or off, or changes how long it is
// kept. Turning it off deletes every kept text at once, so the form asks
// first.
export async function saveTraceSettings(
  _prev: TraceSettingsState,
  form: FormData,
): Promise<TraceSettingsState> {
  const by = await actor();
  const mode = String(form.get("mode") ?? "");
  if (mode !== "none" && mode !== "store") return { error: "Unknown setting." };
  const days = Number(form.get("days") ?? 7);
  if (!Number.isSafeInteger(days) || days < 1 || days > 30) {
    return { error: "Days must be a whole number from 1 to 30." };
  }
  let saved;
  try {
    saved = await api.setTraceSettings(mode, days, by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {
    saved: {
      mode: saved.contentMode,
      days: saved.contentRetentionDays,
      deleted: saved.deleted ?? 0,
    },
  };
}
