"use client";

import Link from "next/link";
import { useActionState } from "react";
import { replayPolicy, type ReplayState } from "@/app/actions/policies";
import { OutcomeBadge } from "@/components/badges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dateTime, money } from "@/lib/format";
import type { ReplayResult } from "@/lib/types";

const n = (count: number) => count.toLocaleString("en-US");

// Replays a policy against the actions agents really asked for, and shows
// what it would have changed. Give it `source`, a draft, or `version`, a
// stored one. It reads the decision log and records nothing.
export function PolicyReplay({
  source,
  version,
  agents,
}: {
  source?: string;
  version?: number;
  agents: string[];
}) {
  const [state, action, pending] = useActionState<ReplayState, FormData>(replayPolicy, {});
  const what = version === undefined ? "this draft" : `version ${version}`;

  return (
    <section
      data-testid="policy-replay"
      className="space-y-4 rounded-xl border border-border bg-card p-4"
    >
      <div>
        <h2 className="text-lg font-normal">Replay against past actions</h2>
        <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
          See what {what} would have decided for the actions your agents really asked for, next to
          what was decided then. Nothing is changed and nothing is recorded.
        </p>
      </div>

      <form action={action} className="flex flex-wrap items-end gap-3">
        {version === undefined ? (
          <input type="hidden" name="source" value={source ?? ""} />
        ) : (
          <input type="hidden" name="version" value={version} />
        )}
        <div className="grid gap-2">
          <Label htmlFor="replay-days">Last</Label>
          <select
            id="replay-days"
            name="days"
            defaultValue="7"
            className="h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring"
          >
            <option value="1">1 day</option>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="replay-agent">Agent (optional)</Label>
          <Input id="replay-agent" name="agent" list="replay-agents" className="w-44" />
          <datalist id="replay-agents">
            {agents.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="replay-tool">Tool (optional)</Label>
          <Input id="replay-tool" name="tool" className="w-36" />
        </div>
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? "Replaying…" : "Replay"}
        </Button>
      </form>

      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      {state.result && <Result result={state.result} />}
    </section>
  );
}

function Result({ result: r }: { result: ReplayResult }) {
  return (
    <div className="space-y-4" aria-live="polite" data-testid="replay-result">
      <p className="text-sm" data-testid="replay-summary">
        {r.replayed === 0 ? (
          "No decisions to replay in this window."
        ) : r.changed === 0 ? (
          <>
            Replayed {n(r.replayed)} decision{r.replayed === 1 ? "" : "s"}.{" "}
            <span className="text-emerald-300">None would have changed.</span>
          </>
        ) : (
          <>
            Replayed {n(r.replayed)} decision{r.replayed === 1 ? "" : "s"}.{" "}
            <span className="text-amber-200">
              {n(r.changed)} would have been decided differently.
            </span>
          </>
        )}
      </p>

      {r.transitions.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {r.transitions.map((t) => (
            <li
              key={`${t.from}>${t.to}`}
              className="flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm"
            >
              <span className="tabular font-medium">{n(t.count)}</span>
              <OutcomeBadge outcome={t.from} />
              <span className="text-muted-foreground">to</span>
              <OutcomeBadge outcome={t.to} />
            </li>
          ))}
        </ul>
      )}

      {r.rules.length > 0 && (
        <p className="text-xs text-muted-foreground">
          By rule:{" "}
          {r.rules.map((x, i) => (
            <span key={x.rule}>
              {i > 0 && ", "}
              <span className="font-mono">{x.rule}</span> {n(x.count)}
            </span>
          ))}
        </p>
      )}

      {r.errors > 0 && (
        <p className="text-xs text-amber-200">
          {n(r.errors)} could not be evaluated, usually because a rule reads a param the action did
          not send. Each would be blocked.
        </p>
      )}

      {r.examples.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b border-border">
                <th className="px-3 py-2 font-normal">When</th>
                <th className="px-3 py-2 font-normal">Agent</th>
                <th className="px-3 py-2 font-normal">Tool</th>
                <th className="px-3 py-2 font-normal">Amount</th>
                <th className="px-3 py-2 font-normal">Was</th>
                <th className="px-3 py-2 font-normal">Would be</th>
              </tr>
            </thead>
            <tbody>
              {r.examples.map((e) => (
                <tr key={e.decisionId} className="border-b border-border last:border-0">
                  <td className="tabular px-3 py-2 whitespace-nowrap text-muted-foreground">
                    {dateTime(e.at)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{e.agent}</td>
                  <td className="px-3 py-2 font-mono text-[13px]">{e.tool}</td>
                  <td className="tabular px-3 py-2">
                    {e.amountMinor === null ? "" : money(e.amountMinor, e.currency)}
                  </td>
                  <td className="px-3 py-2">
                    <OutcomeBadge outcome={e.was.outcome} />
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-2">
                      <OutcomeBadge outcome={e.now.outcome} />
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {e.now.reasons.join(", ")}
                      </span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.changed > r.examples.length && (
            <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
              The newest {n(r.examples.length)} of {n(r.changed)}. The counts above cover all of
              them. See the rest in <Link href="/decisions">Decisions</Link>.
            </p>
          )}
        </div>
      )}

      <ul className="space-y-1 text-xs text-muted-foreground">
        {r.beforePolicy > 0 && (
          <li>
            {n(r.beforePolicy)} more decision{r.beforePolicy === 1 ? " was" : "s were"} answered
            before the policy was asked, and {r.beforePolicy === 1 ? "is" : "are"} left out.
          </li>
        )}
        {r.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </div>
  );
}
