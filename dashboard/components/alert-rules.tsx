"use client";

import { useActionState } from "react";
import { saveAlertRules, type AlertRulesState } from "@/app/actions/alerts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ALERT_KINDS, type AlertKind, type AlertRules } from "@/lib/types";

interface NumberField {
  name: "threshold" | "window_minutes";
  label: string;
  min: number;
  max: number;
}

// What each rule means, in the words of the page, and the numbers it takes.
// The ranges match the backend, which checks them again.
const RULES: Record<AlertKind, { title: string; text: string; numbers: NumberField[] }> = {
  blocked_repeatedly: {
    title: "Blocked repeatedly",
    text: "One agent is blocked several times in a short while. It is often broken, or being steered.",
    numbers: [
      { name: "threshold", label: "Blocks", min: 2, max: 1000 },
      { name: "window_minutes", label: "Within minutes", min: 1, max: 1440 },
    ],
  },
  secret_found: {
    title: "Secret in an action",
    text: "Screening found a key, token or private key in what an agent tried to send.",
    numbers: [],
  },
  injection_found: {
    title: "Injected wording",
    text: "Screening found wording that tries to steer a model, such as an instruction to ignore its rules.",
    numbers: [],
  },
  unusual_action: {
    title: "Unusual action",
    text: "An action is far from what this agent normally does. Only once Riskbound has learned the agent.",
    numbers: [{ name: "threshold", label: "Score from", min: 30, max: 100 }],
  },
  risk_score_high: {
    title: "High risk score",
    text: "An agent's saved risk score reaches the line.",
    numbers: [{ name: "threshold", label: "Score from", min: 1, max: 100 }],
  },
  kill_switch_on: {
    title: "Kill switch on",
    text: "Someone turned on the kill switch. The alert closes when it is released.",
    numbers: [],
  },
  evidence_check_failed: {
    title: "Evidence check failed",
    text: "A check of the evidence log did not pass.",
    numbers: [],
  },
  run_limit_reached: {
    title: "Run reached its budget",
    text: "One run of an agent used up its budget of actions, spend or time, and its next action was blocked. Budgets are set on the Agents page.",
    numbers: [],
  },
  tool_changed: {
    title: "Tool changed after approval",
    text: "A tool's name, description or inputs are no longer what a person approved. Tools are approved on the Agents page.",
    numbers: [],
  },
};

// Without `canChange` (a person who is not an admin) the rules are shown
// and cannot be changed.
export function AlertRulesForm({ rules, canChange }: { rules: AlertRules; canChange: boolean }) {
  const [state, action, pending] = useActionState<AlertRulesState, FormData>(saveAlertRules, {});
  return (
    // The key resets the fields when the saved rules change.
    <form key={JSON.stringify(rules)} action={action} data-testid="alert-rules">
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {ALERT_KINDS.map((kind) => {
          const rule = rules[kind];
          const meta = RULES[kind];
          return (
            <li
              key={kind}
              className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 p-5"
            >
              <label className="flex w-full min-w-0 max-w-xl cursor-pointer items-start gap-3 sm:w-auto sm:flex-1">
                <input
                  type="checkbox"
                  name={`${kind}.enabled`}
                  defaultChecked={rule.enabled}
                  disabled={!canChange}
                  className="mt-1 size-4 accent-foreground"
                />
                <span>
                  <span className="block text-sm">{meta.title}</span>
                  <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                    {meta.text}
                  </span>
                </span>
              </label>
              {meta.numbers.length > 0 && (
                <div className="flex flex-wrap items-end gap-3 pl-7 sm:pl-0">
                  {meta.numbers.map((n) => (
                    <label key={n.name} className="grid gap-1.5 text-xs text-muted-foreground">
                      {n.label}
                      <Input
                        name={`${kind}.${n.name}`}
                        type="number"
                        inputMode="numeric"
                        min={n.min}
                        max={n.max}
                        step={1}
                        required
                        defaultValue={rule[n.name]}
                        disabled={!canChange}
                        className="w-24"
                      />
                    </label>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <div className="mt-4 flex flex-wrap items-center gap-4">
        {canChange ? (
          <Button type="submit" disabled={pending}>
            Save rules
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">Changing rules needs the admin role.</p>
        )}
        {state.error && (
          <p role="alert" className="text-xs text-destructive">
            {state.error}
          </p>
        )}
        {!state.error && state.saved && (
          <p
            role="status"
            data-testid="alert-rules-saved"
            className="text-xs text-muted-foreground"
          >
            Saved.
          </p>
        )}
      </div>
    </form>
  );
}
