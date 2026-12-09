import type { Metadata } from "next";
import Link from "next/link";
import { notFound, unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { cn } from "cn";
import { OutcomeBadge, RunStatusBadge, StatusBadge } from "@/components/badges";
import { Findings } from "@/components/findings";
import { RunControlPanel } from "@/components/run-control";
import { Empty, Loading, PageHeader, SectionTitle } from "@/components/page-header";
import { ApiError, api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";
import { dateTime, day, dayWithYear, duration, money } from "@/lib/format";
import type { Run, RunDecision, RunStep, RunText, RunVerify, StepKind } from "@/lib/types";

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
  // What the run has used and whether it was stopped. An older backend has
  // no such route, and the run is still shown.
  const [{ role }, control] = await Promise.all([
    requireSession(),
    api.runControl(id).catch(() => null),
  ]);
  const controls = control && (
    <section>
      <SectionTitle>Budget and stop</SectionTitle>
      <RunControlPanel control={control} canStop={can(role, "admin")} />
    </section>
  );
  // There is nothing to check when the steps never arrived.
  // The seal check and the kept text are asked for together. Either can fail
  // and the run is still shown. A run whose steps were deleted has no text
  // left to ask for.
  const [verify, kept] = run
    ? await Promise.all([
        api.verifyRun(id).catch(() => null),
        run.purgedAt ? new Map<string, RunText>() : keptText(id),
      ])
    : [null, null];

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
        {controls}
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
  const textFailed = kept === null && steps.some((s) => (s.io ?? []).some((t) => t.stored));
  // The steps were deleted after the retention period. An older backend does
  // not say so on the run, so the seal check's answer counts too.
  const purged = Boolean(run.purgedAt) || verify?.purged === true;
  // Whether any kept text is on the page. Reading it was recorded.
  const textShown =
    kept !== null &&
    steps.some((s) => (s.io ?? []).some((t) => t.stored && kept.has(textKey(s.id, t.name))));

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
        <Fact label={run.status === "abandoned" ? "Closed after" : "Duration"}>
          {run.endedAt ? duration(ms(run.startedAt, run.endedAt)) : "Still open"}
        </Fact>
        <Fact label="Status">
          <RunStatusBadge status={run.status} />
        </Fact>
      </dl>

      {run.status === "abandoned" && (
        <p className="text-sm text-muted-foreground">
          The agent never ended this run, so Riskbound closed it after a day with no new steps. What
          did arrive is sealed.
        </p>
      )}

      {controls}

      <Integrity run={run} verify={verify} />

      <section>
        <SectionTitle
          aside={
            <span className="text-xs text-muted-foreground">
              {purged ? "Deleted" : `${steps.length} step${steps.length === 1 ? "" : "s"}`}
            </span>
          }
        >
          Steps
        </SectionTitle>
        {!purged && (
          <p className="mb-3 text-sm text-muted-foreground">
            In the order they ran. For each text a step read or wrote, Riskbound holds its name, its
            length and its SHA-256 hash. It holds the text itself only where this organisation has
            turned storing on.
          </p>
        )}
        {textShown && (
          <p className="mb-3 text-sm text-muted-foreground">
            Opening this text is recorded in the evidence log, with your name.
          </p>
        )}
        {textFailed && (
          <p role="alert" className="mb-3 text-sm text-destructive">
            The text kept for this run could not be loaded just now. Reload the page to try again.
          </p>
        )}
        {purged && rows.length === 0 ? (
          <Empty>The steps of this run are no longer kept.</Empty>
        ) : rows.length === 0 ? (
          <Empty>
            {run.status === "open"
              ? "No steps reported for this run yet."
              : "No steps were reported for this run."}
          </Empty>
        ) : (
          <ol className="divide-y divide-border rounded-xl border border-border">
            {rows.map(({ step, depth }) => (
              <StepRow
                key={step.id}
                step={step}
                depth={depth}
                span={span}
                decisions={decisions.filter((d) => d.stepId === step.id)}
                kept={kept}
              />
            ))}
          </ol>
        )}
      </section>

      {loose.length > 0 && (
        <section>
          <SectionTitle>{purged ? "Decisions" : "Decisions with no step"}</SectionTitle>
          <p className="mb-3 text-sm text-muted-foreground">
            {purged
              ? "Made during this run. Decisions are kept after the steps are deleted."
              : "Made during this run, but not tied to one of the steps above."}
          </p>
          <DecisionList decisions={loose} />
        </section>
      )}

      <p className="font-mono text-xs text-muted-foreground">Run {run.id}</p>
    </>
  );
}

// The text still kept for the run, by step and name. Null when it could not
// be read.
async function keptText(id: string): Promise<Map<string, RunText> | null> {
  try {
    const texts = await api.runContent(id);
    return new Map(texts.map((t) => [textKey(t.stepId, t.name), t]));
  } catch (err) {
    // A redirect to sign in must still go through.
    unstable_rethrow(err);
    return null;
  }
}

const textKey = (stepId: string, name: string) => `${stepId}\n${name}`;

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
  // The steps were deleted on schedule. Nothing is left to compare with the
  // seal, which is not the same as a seal that does not match.
  if (verify.purged) {
    const sealed = verify.digest?.sealed ?? run.digest;
    return (
      <section className="rounded-md border border-border p-5">
        <p className="text-lg">
          {run.purgedAt
            ? `The steps of this run were deleted on ${dayWithYear(run.purgedAt)}, after the retention period.`
            : "The steps of this run were deleted after the retention period."}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          The run was sealed in evidence entry {entry}. The seal remains in the evidence log.
        </p>
        {sealed && (
          <dl className="mt-3 space-y-1 font-mono text-xs break-all text-muted-foreground">
            <Digest label="Digest" value={sealed} />
          </dl>
        )}
        <EvidenceLink />
      </section>
    );
  }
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
      <EvidenceLink />
    </section>
  );
}

function EvidenceLink() {
  return (
    <p className="mt-3 text-xs text-muted-foreground">
      <Link href="/evidence" className="underline-offset-4 hover:text-foreground hover:underline">
        Check the whole evidence log →
      </Link>
    </p>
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
  kept,
}: {
  step: RunStep;
  depth: number;
  span: { start: number; length: number };
  decisions: RunDecision[];
  kept: Map<string, RunText> | null;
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
              <li key={`${t.name}:${t.sha256}`}>
                <p
                  title={`SHA-256 ${t.sha256}. ${t.stored ? "The text is kept for a time." : "The text is not held."}`}
                >
                  <span className="font-mono text-foreground/90">{t.name}</span>,{" "}
                  {t.chars.toLocaleString("en-US")} character{t.chars === 1 ? "" : "s"},{" "}
                  <span className="font-mono">sha256 {t.sha256.slice(0, 8)}…</span>
                </p>
                {t.stored && <KeptText text={kept?.get(textKey(step.id, t.name))} failed={!kept} />}
              </li>
            ))}
          </ul>
        )}

        <Findings
          items={step.findings}
          className="mt-1.5"
          label="Found in this step"
          note="This shows the kind and the place, not the words that matched."
        />

        {step.source === "gateway" ? (
          <p
            className="mt-1.5 text-xs text-muted-foreground"
            title="The gateway saw this call itself as it passed through. The agent did not report it."
          >
            Recorded by the gateway
          </p>
        ) : (
          <p
            className="mt-1.5 text-xs text-muted-foreground/70"
            title="This is the agent's own account of the step, sent through the SDK."
          >
            Reported by the agent
          </p>
        )}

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

// The text of one thing a step read or wrote, where it is kept. Shown as
// plain text: React escapes it, so nothing in it can run.
function KeptText({ text, failed }: { text: RunText | undefined; failed: boolean }) {
  if (!text) {
    return (
      <p className="mt-0.5 mb-1.5 text-muted-foreground/70">
        {failed ? "The text could not be loaded." : "The text is no longer kept."}
      </p>
    );
  }
  return (
    <div className="mt-1 mb-2">
      <pre
        tabIndex={0}
        className="max-h-64 overflow-auto rounded-md border border-border bg-card px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/90"
      >
        {text.text}
      </pre>
      <p className="mt-1 text-muted-foreground/70">
        Kept until {day(text.expiresAt)}.{text.truncated && " Cut to the first 16,000 characters."}
      </p>
    </div>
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
