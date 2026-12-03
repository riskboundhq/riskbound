import Link from "next/link";
import { Suspense } from "react";
import { ApprovalsList } from "@/components/approvals-list";
import { DecisionsTable } from "@/components/decisions-table";
import { KillSwitchControl } from "@/components/kill-switch";
import { LiveRefresh } from "@/components/live-refresh";
import { Loading, PageHeader, SectionTitle, Tile } from "@/components/page-header";
import { api, setupState } from "@/lib/api";

export default function OverviewPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Overview"
        description="What your agents are doing, and what is waiting for you."
      >
        <LiveRefresh />
      </PageHeader>

      <Suspense fallback={null}>
        <SetupNote />
      </Suspense>

      <Suspense fallback={<Loading rows={2} />}>
        <Stats />
      </Suspense>

      <section>
        <SectionTitle
          aside={
            <Link href="/approvals" className="text-xs text-muted-foreground hover:text-foreground">
              All approvals →
            </Link>
          }
        >
          Waiting for approval
        </SectionTitle>
        <Suspense fallback={<Loading />}>
          <Pending />
        </Suspense>
      </section>

      <section>
        <SectionTitle
          aside={
            <Link href="/decisions" className="text-xs text-muted-foreground hover:text-foreground">
              Full log →
            </Link>
          }
        >
          Latest decisions
        </SectionTitle>
        <Suspense fallback={<Loading rows={5} />}>
          <Recent />
        </Suspense>
      </section>
    </div>
  );
}

async function Stats() {
  const [tenant, { items: pending }, day, chain] = await Promise.all([
    api.tenant(),
    api.pendingApprovals(),
    api.lastDay(),
    api.verifyChain(),
  ]);
  const { counts, total: lastDay, capped } = day;

  const segments = [
    { key: "allow", label: "allowed", n: counts.allow, className: "bg-emerald-400/80" },
    { key: "ask", label: "asked", n: counts.ask_human, className: "bg-amber-300/80" },
    { key: "dry", label: "dry run", n: counts.dry_run, className: "bg-sky-300/80" },
    { key: "block", label: "blocked", n: counts.block, className: "bg-primary" },
  ];
  const sum = Math.max(
    1,
    segments.reduce((t, s) => t + s.n, 0),
  );

  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <Tile label="Kill switch">
        <p className="flex items-center gap-2 text-sm">
          <span
            className={`size-2 rounded-full ${tenant.killSwitch ? "bg-primary" : "bg-emerald-400"}`}
            aria-hidden
          />
          {tenant.killSwitch ? "On. Every agent is stopped." : "Off. Agents act within policy."}
        </p>
        <div className="mt-4">
          <KillSwitchControl on={tenant.killSwitch} />
        </div>
      </Tile>
      <Tile label="Waiting for you">
        <p className="font-heading tabular text-4xl font-light">{pending.length}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          approval{pending.length === 1 ? "" : "s"} open
        </p>
      </Tile>
      <Tile label="Last 24 hours">
        <p className="font-heading tabular text-4xl font-light">
          {lastDay}
          {capped && "+"}
        </p>
        <div className="mt-3 flex h-1.5 overflow-hidden rounded-full bg-white/[0.04]" aria-hidden>
          {segments.map((seg) => (
            <div
              key={seg.key}
              className={seg.className}
              style={{ width: `${(seg.n / sum) * 100}%` }}
            />
          ))}
        </div>
        <p className="tabular mt-2 text-xs text-muted-foreground">
          {segments
            .filter((seg) => seg.n > 0)
            .map((seg) => `${seg.n} ${seg.label}`)
            .join(" · ") || "No decisions yet"}
        </p>
      </Tile>
      <Tile label="Evidence chain">
        <p className="flex items-center gap-2 text-sm">
          <span
            className={`size-2 rounded-full ${chain.ok ? "bg-emerald-400" : "bg-primary"}`}
            aria-hidden
          />
          {chain.ok ? "Intact" : `Broken at event ${chain.brokenAtSeq}`}
        </p>
        <p className="tabular mt-1 text-xs text-muted-foreground">
          {chain.checked} events checked just now
        </p>
      </Tile>
    </div>
  );
}

async function Pending() {
  const { items, fetchedAt } = await api.pendingApprovals();
  return <ApprovalsList items={items.slice(0, 5)} now={fetchedAt} />;
}

async function Recent() {
  const rows = await api.decisions({ limit: 10 });
  return <DecisionsTable rows={rows} />;
}

// A self-hosted install that is not set up yet points to the first-run page.
async function SetupNote() {
  const state = await setupState();
  if (state?.mode !== "self_host" || state.done) return null;
  return (
    <p role="status" className="rounded-md border border-amber-400/40 px-3 py-2 text-sm">
      Setup is not finished: agents cannot act until there is an agent key and a live policy.{" "}
      <Link href="/setup" className="underline underline-offset-4">
        Finish first-run setup
      </Link>
      .
    </p>
  );
}
