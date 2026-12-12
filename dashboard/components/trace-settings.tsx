"use client";

import { useActionState } from "react";
import { saveTraceSettings, type TraceSettingsState } from "@/app/actions/runs";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { TraceSettings } from "@/lib/types";

// Whether Riskbound keeps the text of traces. Turning it off deletes every
// kept text at once, so it asks first. Turning it on, or changing the
// number of days, does not. Without `canChange` (a person who is not an
// admin) it shows the current state and no controls.
export function TraceSettingsControl({
  settings,
  canChange,
}: {
  settings: TraceSettings;
  canChange: boolean;
}) {
  const [state, action, pending] = useActionState<TraceSettingsState, FormData>(
    saveTraceSettings,
    {},
  );
  const on = settings.contentMode === "store";
  const days = settings.contentRetentionDays;

  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="max-w-xl">
          <p className="text-sm">
            {on
              ? `Kept for ${days} day${days === 1 ? "" : "s"}, when the agent asks.`
              : "Not kept. Riskbound holds only hashes."}
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            {on
              ? "Riskbound holds the prompts and documents your agents choose to send, so a reviewer can read them. A text with a secret in it is never kept. Each text is deleted after the number of days."
              : canChange
                ? "If you turn this on, Riskbound will hold the prompts and documents your agents choose to send, so a reviewer can read them. A text with a secret in it is never kept. Each text is deleted after the number of days you set."
                : "An admin can turn this on. Riskbound then holds the prompts and documents your agents choose to send, so a reviewer can read them."}
          </p>
          {!canChange && (
            <p className="mt-1.5 text-xs text-muted-foreground">
              Changing this needs the admin role.
            </p>
          )}
        </div>

        {canChange && (
          <div className="flex flex-wrap items-end gap-2">
            {/* The key resets the field when the saved number changes. */}
            <form key={`${on}:${days}`} action={action} className="flex items-end gap-2">
              <input type="hidden" name="mode" value="store" />
              <div className="grid gap-2">
                <Label htmlFor="trace-days">Days to keep</Label>
                <Input
                  id="trace-days"
                  name="days"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={30}
                  step={1}
                  required
                  defaultValue={on ? days : 7}
                  className="w-24"
                />
              </div>
              <Button type="submit" variant={on ? "outline" : undefined} disabled={pending}>
                {on ? "Change days" : "Keep text"}
              </Button>
            </form>
            {on && (
              <ConfirmDialog
                trigger={
                  <Button variant="outline" className="text-[#ef8597] hover:text-[#ef8597]">
                    Stop keeping text
                  </Button>
                }
                title="Stop keeping text?"
                description="Every text kept for this organisation's runs is deleted at once and cannot be brought back. Names, lengths and hashes stay. This is recorded with your name."
                confirm="Stop and delete text"
                destructive
                action={action}
                pending={pending}
              >
                <input type="hidden" name="mode" value="none" />
                <input type="hidden" name="days" value={days} />
              </ConfirmDialog>
            )}
          </div>
        )}
      </div>

      {state.error && (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {state.error}
        </p>
      )}
      {!state.error && state.saved && (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          {state.saved.mode === "none"
            ? `Saved. Text is no longer kept. ${deletedLine(state.saved.deleted)}`
            : `Saved. Text is kept for ${state.saved.days} day${state.saved.days === 1 ? "" : "s"}.`}
        </p>
      )}
    </div>
  );
}

const deletedLine = (n: number) =>
  n === 0
    ? "No texts were kept, so nothing was deleted."
    : `${n.toLocaleString("en-US")} text${n === 1 ? " was" : "s were"} deleted.`;
