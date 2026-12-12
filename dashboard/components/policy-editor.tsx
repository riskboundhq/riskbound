"use client";

import { useActionState, useState } from "react";
import type { ActionState } from "@/app/actions";
import { savePolicy, simulatePolicy, type SimulateState } from "@/app/actions/policies";
import { OutcomeBadge } from "@/components/badges";
import { PolicyReplay } from "@/components/policy-replay";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PolicyResult } from "@/lib/types";

const PRESETS = [
  { label: "$40", params: { amount_minor: 4000, currency: "USD" } },
  { label: "$480", params: { amount_minor: 48000, currency: "USD" } },
  { label: "$900", params: { amount_minor: 90000, currency: "USD" } },
];

const pretty = (value: unknown) => JSON.stringify(value, null, 2);

export function PolicyEditor({
  initialSource,
  startedFrom,
  agents,
  canSave,
}: {
  initialSource: string;
  startedFrom: string;
  agents: string[];
  // False for a person who is not an admin. They may read the text, edit a
  // draft and try requests against it, but are not offered Save.
  canSave: boolean;
}) {
  const [source, setSource] = useState(initialSource);
  const [note, setNote] = useState("");
  const [agent, setAgent] = useState(agents[0] ?? "support-bot");
  const [tool, setTool] = useState("refund");
  const [params, setParams] = useState(pretty(PRESETS[1].params));
  const [spent, setSpent] = useState("0");
  const [dryRun, setDryRun] = useState(false);

  const [saveState, save, saving] = useActionState<ActionState, FormData>(savePolicy, {});
  const [sim, simulate, simulating] = useActionState<SimulateState, FormData>(simulatePolicy, {});

  const changed = source !== initialSource;

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="source">Policy text</Label>
          <span className="font-mono text-[11px] text-muted-foreground">
            {startedFrom}
            {changed && " · edited"}
          </span>
        </div>
        <textarea
          id="source"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          spellCheck={false}
          className="min-h-[28rem] w-full resize-y rounded-md border border-input bg-card p-4 font-mono text-[13px] leading-6 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
        />
        {canSave ? (
          <>
            <form action={save} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <input type="hidden" name="source" value={source} />
              <div className="grid flex-1 gap-2">
                <Label htmlFor="note">Note for this version</Label>
                <Input
                  id="note"
                  name="note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="What changed, and why"
                  maxLength={500}
                />
              </div>
              <Button type="submit" disabled={saving || !source.trim()}>
                {saving ? "Saving…" : "Save as new version"}
              </Button>
            </form>
            {saveState.error && (
              <p role="alert" className="text-sm text-destructive">
                {saveState.error}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Saving stores a new version. It does not go live until you make it live.
            </p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            You can change this draft and try requests against it. Saving a version needs the admin
            role.
          </p>
        )}
      </section>

      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        <div>
          <h2 className="text-lg font-normal">Try it</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            See what this draft and the live policy would decide for one request. Policy only:
            limits and stop controls are not applied, and nothing is recorded.
          </p>
        </div>
        <form action={simulate} className="grid gap-3">
          <input type="hidden" name="source" value={source} />
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="agent">Agent</Label>
              <Input
                id="agent"
                name="agent"
                list="agent-keys"
                value={agent}
                onChange={(e) => setAgent(e.target.value)}
              />
              <datalist id="agent-keys">
                {agents.map((a) => (
                  <option key={a} value={a} />
                ))}
              </datalist>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tool">Tool</Label>
              <Input id="tool" name="tool" value={tool} onChange={(e) => setTool(e.target.value)} />
            </div>
          </div>
          <div className="grid gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="params">Params (JSON)</Label>
              <div className="flex gap-1">
                {PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setParams(pretty(p.params))}
                    className="rounded border border-border px-2 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              id="params"
              name="params"
              value={params}
              onChange={(e) => setParams(e.target.value)}
              spellCheck={false}
              rows={4}
              className="w-full rounded-md border border-input bg-background p-3 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
            />
          </div>
          <div className="grid grid-cols-2 items-end gap-3">
            <div className="grid gap-2">
              <Label htmlFor="spent">Spent today (minor units)</Label>
              <Input
                id="spent"
                name="spent"
                inputMode="numeric"
                value={spent}
                onChange={(e) => setSpent(e.target.value)}
              />
            </div>
            <label className="flex h-8 items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="dryRun"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                className="accent-primary"
              />
              Caller can dry run
            </label>
          </div>
          <Button type="submit" variant="outline" disabled={simulating}>
            {simulating ? "Checking…" : "Check this request"}
          </Button>
        </form>

        {sim.error && (
          <p role="alert" className="text-sm text-destructive">
            {sim.error}
          </p>
        )}
        {sim.result && (
          <div className="grid gap-2" aria-live="polite">
            <ResultRow label="This draft" result={sim.result.draft} />
            <ResultRow
              label={sim.result.live ? `Live (v${sim.result.live.version})` : "Live"}
              result={sim.result.live}
              empty="Nothing is live yet, so every action is blocked."
            />
            {sim.result.draft &&
              sim.result.live &&
              sim.result.draft.outcome !== sim.result.live.outcome && (
                <p className="text-xs text-amber-200">This draft changes the outcome.</p>
              )}
          </div>
        )}
      </section>

      <div className="xl:col-span-2">
        <PolicyReplay source={source} agents={agents} />
      </div>
    </div>
  );
}

function ResultRow({
  label,
  result,
  empty,
}: {
  label: string;
  result: PolicyResult | null;
  empty?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2">
      <span className="text-sm">{label}</span>
      {result ? (
        <span className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-muted-foreground">
            {result.reasons.join(", ")}
          </span>
          <OutcomeBadge outcome={result.outcome} />
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">{empty}</span>
      )}
    </div>
  );
}
