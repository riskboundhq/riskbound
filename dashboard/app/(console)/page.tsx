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

  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <Tile label="Kill switch">
        <p className="text-sm">
          {tenant.killSwitch ? "On. Every agent is stopped." : "Off. Agents act within policy."}
        </p>
        <div className="mt-3">
          <KillSwitchControl on={tenant.killSwitch} />
        </div>
      </Tile>
      <Tile label="Waiting for you">
        <p className="font-heading text-3xl">{pending.length}</p>
        <p className="text-xs text-muted-foreground">
          approval{pending.length === 1 ? "" : "s"} open
        </p>
      </Tile>
      <Tile label="Last 24 hours">
        <p className="font-heading text-3xl">
          {lastDay}
          {capped && "+"}
        </p>
        <p className="font-mono text-xs text-muted-foreground">
          {counts.allow} allowed · {counts.ask_human} asked · {counts.dry_run} dry · {counts.block}{" "}
          blocked
        </p>
      </Tile>
      <Tile label="Evidence chain">
        <p className="text-sm">{chain.ok ? "Intact" : `Broken at event ${chain.brokenAtSeq}`}</p>
        <p className="text-xs text-muted-foreground">{chain.checked} events checked just now</p>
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
