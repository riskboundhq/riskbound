import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { cn } from "cn";
import { OutcomeBadge, RunStatusBadge, StatusBadge } from "@/components/badges";
import { Findings } from "@/components/findings";
import { Empty, Loading, PageHeader, SectionTitle } from "@/components/page-header";
import { ApiError, api } from "@/lib/api";
import { dateTime, duration, money } from "@/lib/format";
import type { Run, RunDecision, RunStep, RunVerify, StepKind } from "@/lib/types";

export const metadata: Metadata = { title: "Run" };

// Run ids are UUIDs. Anything else is not a run, and the backend would
// answer 400 rather than 404.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KIND: Record<StepKind, string> = {
  model: "Model call",
  retrieval: "Retrieval",
  tool: "Tool call",
  guardrail: "Guardrail",
  agent: "Agent",
  other: "Step",
};

const ATTR: Record<string, string> = {
  model: "Model",
  provider: "Provider",
  input_tokens: "Input tokens",
  output_tokens: "Output tokens",
  doc_count: "Documents",
  tool: "Tool",
  error_type: "Error",
};

const INDENT_PX = 20;
const MAX_INDENT = 8;

export default function RunPage({ params }: PageProps<"/runs/[id]">) {
  return (
    <div className="space-y-8">
      <Suspense fallback={<Loading rows={8} />}>
        <Detail params={params} />
      </Suspense>
    </div>
  );
}

async function Detail({ params }: { params: PageProps<"/runs/[id]">["params"] }) {
  const id = decodeURIComponent((await params).id);
  if (!UUID.test(id)) notFound();

  let detail;
  try {
    detail = await api.run(id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const { run, steps, decisions } = detail;
  // There is nothing to check when the steps never arrived.
  const verify = run ? await api.verifyRun(id).catch(() => null) : null;

  const back = (
    <Link href="/runs" className="text-sm text-muted-foreground hover:text-foreground">
      ← All runs
    </Link>
  );

  if (!run) {
    return (
      <>
        <PageHeader
          title="Run"
          description="The steps for this run never arrived. Decisions named it, so they are shown here."
        >
          {back}
        </PageHeader>
        <p className="font-mono text-xs text-muted-foreground">{id}</p>
        <section>
          <SectionTitle>Decisions</SectionTitle>
          <DecisionList decisions={decisions} />
        </section>
      </>
    );
  }

  const rows = tree(steps);
  const span = spanOf(run, steps);
  const stepIds = new Set(steps.map((s) => s.id));
  const loose = decisions.filter((d) => d.stepId === null || !stepIds.has(d.stepId));

  return (
    <>
      <PageHeader
        title={run.name ?? "Unnamed run"}
        description="One run of an agent, step by step, with the decisions made along the way."
      >
        {back}
      </PageHeader>

      <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Agent">
          <Link
            href={`/watch/${encodeURIComponent(run.agent)}`}
            className="underline-offset-4 hover:underline"
          >
            {run.agent}
          </Link>
        </Fact>
        <Fact label="Started">{dateTime(run.startedAt)}</Fact>
        <Fact label="Duration">
          {run.endedAt ? duration(ms(run.startedAt, run.endedAt)) : "Still open"}
        </Fact>
        <Fact label="Status">
          <RunStatusBadge status={run.status} />
        </Fact>
      </dl>

      <Integrity run={run} verify={verify} />

      <section>
        <SectionTitle
          aside={
            <span className="text-xs text-muted-foreground">
              {steps.length} step{steps.length === 1 ? "" : "s"}
            </span>
          }
        >
          Steps
        </SectionTitle>
        <p className="mb-3 text-sm text-muted-foreground">
          In the order they ran. For each text a step read or wrote, Riskbound holds its name, its
          length and its SHA-256 hash, not the text itself.
        </p>
        {rows.length === 0 ? (
          <Empty>No steps reported for this run yet.</Empty>
        ) : (
          <ol className="divide-y divide-border rounded-xl border border-border">
            {rows.map(({ step, depth }) => (
              <StepRow
                key={step.id}
                step={step}
                depth={depth}
                span={span}
                decisions={decisions.filter((d) => d.stepId === step.id)}
              />
            ))}
          </ol>
        )}
      </section>

      {loose.length > 0 && (
        <section>
          <SectionTitle>Decisions with no step</SectionTitle>
          <p className="mb-3 text-sm text-muted-foreground">
            Made during this run, but not tied to one of the steps above.
          </p>
          <DecisionList decisions={loose} />
        </section>
      )}

      <p className="font-mono text-xs text-muted-foreground">Run {run.id}</p>
    </>
  );
}

const ms = (from: string, to: string) => new Date(to).getTime() - new Date(from).getTime();

// The steps as a tree, flattened in the order to draw them: each step, then
// its children by seq. A step whose parent is not in the list sits at the top.
function tree(steps: RunStep[]): { step: RunStep; depth: number }[] {
  const ids = new Set(steps.map((s) => s.id));
  const children = new Map<string | null, RunStep[]>();
  for (const s of [...steps].sort((a, b) => a.seq - b.seq)) {
    const parent =
      s.parentId !== null && s.parentId !== s.id && ids.has(s.parentId) ? s.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), s]);
  }
  const out: { step: RunStep; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const step of children.get(parent) ?? []) {
      if (seen.has(step.id)) continue;
      seen.add(step.id);
      out.push({ step, depth });
      walk(step.id, depth + 1);
    }
  };
  walk(null, 0);
  // Steps that only point at each other in a loop still get shown.
  for (const step of steps) if (!seen.has(step.id)) out.push({ step, depth: 0 });
  return out;
}

// The stretch of time the bars are drawn against: from the run's start to
// its end, widened to hold every step. An open run ends at its last step.
function spanOf(run: Run, steps: RunStep[]): { start: number; length: number } {
  const start = Math.min(
    new Date(run.startedAt).getTime(),
    ...steps.map((s) => new Date(s.startedAt).getTime()),
  );
  const end = Math.max(
    run.endedAt ? new Date(run.endedAt).getTime() : start,
    ...steps.map((s) => new Date(s.endedAt).getTime()),
  );
  return { start, length: Math.max(0, end - start) };
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}

function Integrity({ run, verify }: { run: Run; verify: RunVerify | null }) {
  if (!verify) {
    return (
      <section className="rounded-md border border-border p-5">
        <p className="text-lg">This run could not be checked just now.</p>
        <p className="mt-1 text-sm text-muted-foreground">Reload the page to try again.</p>
      </section>
    );
  }
  if (!verify.sealed) {
    return (
      <section className="rounded-md border border-border p-5">
        <p className="text-lg">
          Not sealed yet.{" "}
          {run.status === "open" ? "The run is still open." : (verify.problem ?? "")}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          When a run ends, Riskbound writes a digest of its steps into the signed evidence log.
        </p>
      </section>
    );
  }
  const entry = verify.eventSeq ?? run.closedEventSeq;
  return (
    <section
      className={cn(
        "rounded-md border p-5",
        verify.ok ? "border-emerald-500/30 bg-emerald-500/5" : "border-primary/50 bg-primary/10",
      )}
    >
      {verify.ok ? (
        <p className="text-lg">
          Sealed in evidence entry {entry}. The steps match what was sealed.
        </p>
      ) : (
        <>
          <p className="text-lg">This run does not match its seal.</p>
          <p className="mt-1 text-sm">
            {verify.problem ?? "The check failed."} Evidence entry {entry}.
          </p>
        </>
      )}
      {verify.digest && (
        <dl className="mt-3 space-y-1 font-mono text-xs break-all text-muted-foreground">
          {verify.ok ? (
            <Digest label="Digest" value={verify.digest.recomputed} />
          ) : (
            <>
              <Digest label="Sealed" value={verify.digest.sealed} />
              <Digest label="Stored" value={verify.digest.stored} />
              <Digest label="Now" value={verify.digest.recomputed} />
            </>
          )}
        </dl>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        <Link href="/evidence" className="underline-offset-4 hover:text-foreground hover:underline">
          Check the whole evidence log →
        </Link>
      </p>
    </section>
  );
}

function Digest({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 font-sans">{label}</dt>
      <dd>{value ?? "missing"}</dd>
    </div>
  );
}

function StepRow({
  step,
  depth,
  span,
  decisions,
}: {
  step: RunStep;
  depth: number;
  span: { start: number; length: number };
  decisions: RunDecision[];
}) {
  const took = ms(step.startedAt, step.endedAt);
  const offset = new Date(step.startedAt).getTime() - span.start;
  // Where the bar sits in the run, in percent. A step too short to see still
  // gets a sliver, kept inside the track.
  const width = span.length > 0 ? Math.min(100, Math.max(1, (took / span.length) * 100)) : 100;
  const left =
    span.length > 0 ? Math.min(100 - width, Math.max(0, (offset / span.length) * 100)) : 0;
  const attrs = Object.entries(step.attrs ?? {});
  const failed = step.status === "error";

  return (
    <li className="grid gap-x-6 gap-y-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_13rem]">
      <div
        className={cn("min-w-0", depth > 0 && "border-l border-border pl-3")}
        style={{ marginLeft: Math.max(0, Math.min(depth, MAX_INDENT) - 1) * INDENT_PX }}
      >
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-xs text-muted-foreground">{KIND[step.kind] ?? step.kind}</span>
          <span className="font-mono text-[13px] break-all">{step.name}</span>
          <RunStatusBadge status={step.status} />
        </div>

        {attrs.length > 0 && (
          <ul aria-label="Details" className="mt-1.5 flex flex-wrap gap-1.5">
            {attrs.map(([key, value]) => (
              <li
                key={key}
                className="max-w-72 truncate rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground"
              >
                {ATTR[key] ?? key}{" "}
                <span
                  className={
                    failed && key === "error_type" ? "text-[#ef8597]" : "text-foreground/90"
                  }
                >
                  {typeof value === "number" ? value.toLocaleString("en-US") : String(value)}
                </span>
              </li>
            ))}
          </ul>
        )}

        {(step.io ?? []).length > 0 && (
          <ul aria-label="Texts" className="mt-1.5 space-y-0.5 text-xs text-muted-foreground">
            {step.io.map((t) => (
              <li
                key={`${t.name}:${t.sha256}`}
                title={`SHA-256 ${t.sha256}. The text is not held.`}
              >
                <span className="font-mono text-foreground/90">{t.name}</span>,{" "}
                {t.chars.toLocaleString("en-US")} character{t.chars === 1 ? "" : "s"},{" "}
                <span className="font-mono">sha256 {t.sha256.slice(0, 8)}…</span>
              </li>
            ))}
          </ul>
        )}

        <p className="mt-1.5 text-xs text-muted-foreground/70">
          {step.source === "gateway" ? "Recorded by the gateway" : "Reported by the agent"}
        </p>

        {decisions.map((d) => (
          <DecisionCard key={d.id} decision={d} className="mt-2" />
        ))}
      </div>

      <div className="md:pt-1">
        <div className="relative h-1 w-full bg-white/[0.05]" aria-hidden>
          <div
            className={cn("absolute inset-y-0", failed ? "bg-[#ef8597]" : "bg-foreground/50")}
            style={{ left: `${left}%`, width: `${width}%` }}
          />
        </div>
        <p className="tabular mt-1.5 flex justify-between text-xs text-muted-foreground">
          <span>+{duration(Math.max(0, offset))}</span>
          <span className="text-foreground/90">{duration(took)}</span>
        </p>
      </div>
    </li>
  );
}

function DecisionList({ decisions }: { decisions: RunDecision[] }) {
  if (decisions.length === 0) return <Empty>No decisions in this run.</Empty>;
  return (
    <ul className="space-y-2">
      {decisions.map((d) => (
        <li key={d.id}>
          <DecisionCard decision={d} />
        </li>
      ))}
    </ul>
  );
}

// One decision, as the decision log shows it, in a small box.
function DecisionCard({ decision: d, className }: { decision: RunDecision; className?: string }) {
  return (
    <div className={cn("rounded-md border border-border bg-card px-3 py-2", className)}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-xs text-muted-foreground">Decision</span>
        <OutcomeBadge outcome={d.outcome} />
        <StatusBadge status={d.status} />
        <span className="font-mono text-[13px] break-all">{d.tool}</span>
        {d.amountMinor !== null && (
          <span className="tabular text-xs">{money(d.amountMinor, d.currency)}</span>
        )}
        <span className="tabular text-xs text-muted-foreground">{dateTime(d.createdAt)}</span>
      </div>
      {(d.reasons.length > 0 || d.policyVersion !== null) && (
        <p className="mt-1 font-mono text-xs break-words text-muted-foreground">
          {d.reasons.join(", ")}
          {d.policyVersion !== null && (
            <span className="ml-1 opacity-60">policy v{d.policyVersion}</span>
          )}
        </p>
      )}
      <Findings items={d.findings} className="mt-1.5" />
    </div>
  );
}
