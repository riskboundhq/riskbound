"use client";

import { useActionState } from "react";
import { recordLoss, setBenchmarkOptIn, updateLoss, type PeopleState } from "@/app/people-actions";
import { OutcomeBadge, StatusText } from "@/components/badges";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { dateTime, money } from "@/lib/format";
import type { Benchmark, BenchmarkMetric, Loss, LossFigures, LossKind } from "@/lib/types";

// What a failure cost (ADR 0043).

const SELECT = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30";

export const KIND: Record<LossKind, string> = {
  wrong_amount: "Wrong amount",
  wrong_recipient: "Wrong person or account",
  duplicate: "Done twice",
  should_not_have_run: "Should not have run",
  unauthorised: "Nobody allowed it",
  data: "Data changed or lost",
  other: "Something else",
};

function Problem({ state }: { state: PeopleState }) {
  if (!state.error) return null;
  return (
    <p role="alert" className="text-xs text-destructive">
      {state.error}
    </p>
  );
}

export function RecordLossForm({ agents }: { agents: string[] }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(recordLoss, {});
  return (
    <form action={action} className="grid gap-4" data-testid="record-loss">
      <div className="grid gap-4 md:grid-cols-3">
        <div className="grid gap-2 md:col-span-2">
          <Label htmlFor="loss-decision">Decision it came from</Label>
          <Input
            id="loss-decision"
            name="decision_id"
            placeholder="The id from the Decisions page. Leave empty if Riskbound was never asked"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="loss-kind">What went wrong</Label>
          <select id="loss-kind" name="kind" defaultValue="wrong_amount" className={SELECT}>
            {(Object.keys(KIND) as LossKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {/* Only for a loss with no decision. With one, these come from it. */}
      <div className="grid gap-4 md:grid-cols-3">
        <div className="grid gap-2">
          <Label htmlFor="loss-agent">Agent, with no decision</Label>
          <select id="loss-agent" name="agent" className={SELECT}>
            {agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="loss-currency">Currency, with no decision</Label>
          <Input id="loss-currency" name="currency" maxLength={8} placeholder="USD" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="loss-when">Day it happened, with no decision</Label>
          <Input id="loss-when" name="occurred_on" type="date" />
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-[1fr_1fr_2fr_auto] md:items-end">
        <div className="grid gap-2">
          <Label htmlFor="loss-amount">Amount lost</Label>
          <Input id="loss-amount" name="amount" required inputMode="decimal" placeholder="120.50" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="loss-recovered">Got back so far</Label>
          <Input id="loss-recovered" name="recovered" inputMode="decimal" placeholder="0" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="loss-note">Note</Label>
          <Input id="loss-note" name="note" maxLength={2000} autoComplete="off" />
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Recording…" : "Record loss"}
        </Button>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        The amounts, the kind and who recorded it go on the signed record. The note stays on this
        page only. A loss from an action Riskbound was never asked about is worth recording too: it
        shows where an agent acts unchecked.
      </p>
      <Problem state={state} />
    </form>
  );
}

function LossActions({ loss }: { loss: Loss }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(updateLoss, {});
  if (loss.status === "closed") {
    return (
      <form action={action} className="inline-flex flex-col items-end gap-1">
        <input type="hidden" name="id" value={loss.id} />
        <input type="hidden" name="status" value="open" />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          Open again
        </Button>
        <Problem state={state} />
      </form>
    );
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-2">
        <form action={action} className="flex items-center gap-2">
          <input type="hidden" name="id" value={loss.id} />
          <Input
            name="recovered"
            aria-label="Got back so far"
            inputMode="decimal"
            defaultValue={(loss.recoveredMinor / 100).toFixed(2)}
            className="h-8 w-20"
          />
          <Button type="submit" size="sm" variant="outline" disabled={pending}>
            Save
          </Button>
        </form>
        <ConfirmDialog
          trigger={
            <Button size="sm" variant="outline">
              Close
            </Button>
          }
          title="Close this loss?"
          description={`It is final at ${money(loss.netMinor, loss.currency)} after what came back. Open it again if more comes back.`}
          confirm="Close loss"
          action={action}
          pending={pending}
        >
          <input type="hidden" name="id" value={loss.id} />
          <input type="hidden" name="status" value="closed" />
        </ConfirmDialog>
      </div>
      <Problem state={state} />
    </div>
  );
}

export function LossesTable({ losses, canChange }: { losses: Loss[]; canChange: boolean }) {
  return (
    <Table data-testid="losses">
      <TableHeader>
        <TableRow>
          <TableHead>When</TableHead>
          <TableHead>Agent</TableHead>
          <TableHead>What went wrong</TableHead>
          <TableHead>Riskbound had said</TableHead>
          <TableHead className="text-right">Lost, and after what came back</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {losses.map((l) => (
          <TableRow key={l.id}>
            <TableCell className="text-sm">
              {dateTime(l.occurredAt)}
              <div className="text-xs text-muted-foreground">{l.recordedBy}</div>
            </TableCell>
            <TableCell className="font-mono text-sm">
              {l.agent}
              {l.tool && <div className="text-xs text-muted-foreground">{l.tool}</div>}
            </TableCell>
            <TableCell className="text-sm whitespace-normal">
              {KIND[l.kind]}
              {l.note && <div className="max-w-52 text-xs text-muted-foreground">{l.note}</div>}
            </TableCell>
            <TableCell>
              {l.decisionOutcome ? (
                <OutcomeBadge outcome={l.decisionOutcome} />
              ) : (
                <StatusText tone="stop">Never asked</StatusText>
              )}
            </TableCell>
            <TableCell className="text-right text-sm">
              {money(l.amountMinor, l.currency)}
              <div className="text-xs text-muted-foreground">
                {money(l.netMinor, l.currency)} after, {l.status === "closed" ? "closed" : "open"}
              </div>
              {/* Under the figures, so the table fits a narrow page. */}
              {canChange && (
                <div className="mt-2">
                  <LossActions loss={l} />
                </div>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function LossFiguresTable({ figures }: { figures: LossFigures[] }) {
  return (
    <Table data-testid="loss-figures">
      <TableHeader>
        <TableRow>
          <TableHead>Agent</TableHead>
          <TableHead className="text-right">Losses</TableHead>
          <TableHead className="text-right">Never asked</TableHead>
          <TableHead className="text-right">After what came back</TableHead>
          <TableHead className="text-right">Money its actions moved</TableHead>
          <TableHead className="text-right">Loss rate</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {figures.map((f) => (
          <TableRow key={`${f.agent}/${f.currency}`}>
            <TableCell className="font-mono text-sm">{f.agent}</TableCell>
            <TableCell className="text-right text-sm">{f.losses}</TableCell>
            <TableCell className="text-right text-sm">{f.notChecked}</TableCell>
            <TableCell className="text-right text-sm">{money(f.netMinor, f.currency)}</TableCell>
            <TableCell className="text-right text-sm">{money(f.movedMinor, f.currency)}</TableCell>
            <TableCell className="text-right text-sm">
              {f.lossRateBps === null ? "Nothing moved" : `${(f.lossRateBps / 100).toFixed(2)}%`}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const METRICS: Record<BenchmarkMetric, { label: string; show: (v: number) => string }> = {
  blocked_share: { label: "Actions blocked", show: (v) => `${(v * 100).toFixed(1)}%` },
  held_share: { label: "Actions sent to a person", show: (v) => `${(v * 100).toFixed(1)}%` },
  failed_share: {
    label: "Actions that ran and failed",
    show: (v) => `${(v * 100).toFixed(1)}%`,
  },
  losses_per_10k_actions: {
    label: "Losses for each 10,000 actions that ran",
    show: (v) => v.toFixed(1),
  },
  loss_rate_bps: {
    label: "Money lost, of the money moved",
    show: (v) => `${(v / 100).toFixed(2)}%`,
  },
};

export function BenchmarkBox({ on, benchmark }: { on: boolean; benchmark: Benchmark | null }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(setBenchmarkOptIn, {});
  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-5" data-testid="benchmark">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-2">
          <p className="text-sm">
            {on
              ? "Your figures are counted in the benchmark, and you can read it."
              : "Your figures are not counted in the benchmark."}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            The benchmark is five ratios, such as the share of actions blocked, each worked out
            inside one organisation and then pooled. What leaves your organisation is those five
            numbers, never an action, an amount, an agent or your name. A pooled figure is shown
            only when at least five organisations stand behind it. Only organisations that are
            counted can read it.
          </p>
        </div>
        {on ? (
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="outline">
                Stop being counted
              </Button>
            }
            title="Stop being counted?"
            description="Your figures leave the benchmark from the next time it is worked out, and you can no longer read it."
            confirm="Stop being counted"
            action={action}
            pending={pending}
          >
            <input type="hidden" name="on" value="false" />
          </ConfirmDialog>
        ) : (
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="outline">
                Count us in
              </Button>
            }
            title="Count your figures in the benchmark?"
            description="Five ratios from your organisation are pooled with those of the others that are counted. Nothing that names you, an agent or an action is used. You can stop at any time."
            confirm="Count us in"
            action={action}
            pending={pending}
          >
            <input type="hidden" name="on" value="true" />
          </ConfirmDialog>
        )}
      </div>
      {on && benchmark && (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Last {benchmark.windowDays} days</TableHead>
                <TableHead className="text-right">You</TableHead>
                <TableHead className="text-right">Middle organisation</TableHead>
                <TableHead className="text-right">Middle half</TableHead>
                <TableHead className="text-right">Organisations</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(Object.keys(METRICS) as BenchmarkMetric[]).map((m) => {
                const pooled = benchmark.pooled.find((p) => p.metric === m);
                const own = benchmark.own[m];
                const { label, show } = METRICS[m];
                return (
                  <TableRow key={m}>
                    <TableCell className="text-sm">{label}</TableCell>
                    <TableCell className="text-right text-sm">
                      {own === null ? "No data" : show(own)}
                    </TableCell>
                    <TableCell className="text-right text-sm">
                      {pooled ? show(pooled.median) : "Too few"}
                    </TableCell>
                    <TableCell className="text-right text-sm">
                      {pooled ? `${show(pooled.p25)} to ${show(pooled.p75)}` : ""}
                    </TableCell>
                    <TableCell className="text-right text-sm">
                      {pooled ? pooled.organisations : `Fewer than ${benchmark.minOrganisations}`}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {benchmark.own.enough
              ? "Your own figures are in the pool."
              : `Your own figures are not in the pool yet: an organisation is counted once it has ${benchmark.minDecisions} checked actions in the period.`}{" "}
            Losses are what each organisation recorded itself, so the loss figures are only as
            complete as that.
          </p>
        </>
      )}
      <Problem state={state} />
    </div>
  );
}
