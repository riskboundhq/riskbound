import { money } from "@/lib/format";
import Link from "next/link";
import { Suspense } from "react";
import { ApprovalsList } from "@/components/approvals-list";
import { DecisionsTable } from "@/components/decisions-table";
import { GetStarted } from "@/components/get-started";
import { Exposed, Journey } from "@/components/journey";
import { KillSwitchControl } from "@/components/kill-switch";
import { LiveRefresh } from "@/components/live-refresh";
import { Loading, PageHeader, SectionTitle, Tile } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";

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
        <Journey />
      </Suspense>

      <Suspense fallback={null}>
        <GetStarted />
      </Suspense>

      <Suspense fallback={<Loading rows={2} />}>
        <Stats />
      </Suspense>

      <Suspense fallback={null}>
        <Exposed />
      </Suspense>

      <Suspense fallback={null}>
        <UsageNote />
      </Suspense>

      <Suspense fallback={null}>
        <ValueNote />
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
  const [{ role }, tenant, { items: pending }, day, chain] = await Promise.all([
    requireSession(),
    api.tenant(),
    api.pendingApprovals(),
    api.lastDay(),
    api.verifyChain(),
  ]);
  const { counts, total: lastDay, capped } = day;

  const segments = [
    { key: "allow", label: "allowed", n: counts.allow, className: "bg-foreground/50" },
    { key: "ask", label: "asked", n: counts.ask_human, className: "bg-[#e2c27d]" },
    { key: "dry", label: "dry run", n: counts.dry_run, className: "bg-[#a9c4d6]" },
    { key: "block", label: "blocked", n: counts.block, className: "bg-[#ef8597]" },
  ];
  const sum = Math.max(
    1,
    segments.reduce((t, s) => t + s.n, 0),
  );

  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <Tile label="Kill switch">
        <p className="font-heading text-2xl font-light">{tenant.killSwitch ? "On" : "Off"}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {tenant.killSwitch ? "Every agent is stopped." : "Agents act within policy."}
        </p>
        {can(role, "admin") && (
          <div className="mt-4">
            <KillSwitchControl on={tenant.killSwitch} />
          </div>
        )}
      </Tile>
      <Tile label={can(role, "approve") ? "Waiting for you" : "Waiting for a person"}>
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
        <div className="mt-3 flex h-px bg-border" aria-hidden>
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
        <p className={`font-heading text-2xl font-light ${chain.ok ? "" : "text-[#ef8597]"}`}>
          {chain.ok ? "Intact" : `Broken at ${chain.brokenAtSeq}`}
        </p>
        <p className="tabular mt-1 text-xs text-muted-foreground">
          {chain.checked} events checked just now
        </p>
      </Tile>
    </div>
  );
}

async function Pending() {
  const [{ role }, { items, fetchedAt }] = await Promise.all([
    requireSession(),
    api.pendingApprovals(),
  ]);
  return (
    <ApprovalsList items={items.slice(0, 5)} now={fetchedAt} canAnswer={can(role, "approve")} />
  );
}

async function Recent() {
  const rows = await api.decisions({ limit: 10 });
  return <DecisionsTable rows={rows} />;
}

// The money in the actions Riskbound checked in the last 30 days, for each
// currency, and what became of it. Nothing until an action carries an
// amount, and nothing on an older backend. Currencies are never added
// together.
async function ValueNote() {
  const value = await api.value();
  if (!value || value.currencies.length === 0) return null;
  const sum = (minor: number, currency: string) =>
    // With no currency we cannot know where the decimal point goes.
    currency ? money(minor, currency) : `${minor.toLocaleString("en-GB")} minor units`;
  return (
    <div className="rounded-xl border border-border bg-card p-5" data-testid="value-checked">
      <p className="text-xs font-medium text-muted-foreground">
        Money in checked actions, last {value.days} days
      </p>
      <ul className="mt-3 space-y-3">
        {value.currencies.map((c) => (
          <li
            key={c.currency || "none"}
            className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1"
          >
            <p className="tabular text-sm">
              {sum(c.checked_minor, c.currency)}
              <span className="text-muted-foreground">
                {" "}
                {c.currency ? "" : "with no currency named, "}in {c.actions.toLocaleString("en-GB")}{" "}
                {c.actions === 1 ? "action" : "actions"}
              </span>
            </p>
            <p className="tabular text-xs text-muted-foreground">
              {sum(c.allowed_minor, c.currency)} allowed · {sum(c.held_minor, c.currency)} sent to a
              person · {sum(c.blocked_minor, c.currency)} blocked
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">
        Counted from the amount each action carried. An action with no amount is not in it.
      </p>
    </div>
  );
}

// A self-hosted install that is not set up yet points to the first-run page.
// Checked actions this month, and how much of the allowance is used when
// the server sets one (a hosted service). Nothing on an older backend.
async function UsageNote() {
  const usage = await api.usage();
  if (!usage) return null;
  const n = (v: number) => v.toLocaleString("en-GB");
  const resets = new Date(usage.period_end).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const share =
    usage.included === null ? null : Math.min(1, usage.checked_actions / usage.included);
  const over = usage.remaining === 0;
  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <p className="text-xs font-medium text-muted-foreground">Checked actions this month</p>
        <p className="tabular text-sm">
          {n(usage.checked_actions)}
          {usage.included !== null && (
            <span className="text-muted-foreground"> of {n(usage.included)}</span>
          )}
        </p>
      </div>
      {share !== null && (
        <div className="mt-3 h-px bg-border" aria-hidden>
          <div
            className={over ? "h-px bg-[#ef8597]" : "h-px bg-foreground/60"}
            style={{ width: `${share * 100}%` }}
          />
        </div>
      )}
      <p className={`mt-2 text-xs ${over ? "text-[#ef8597]" : "text-muted-foreground"}`}>
        {usage.included === null
          ? "No monthly limit on this server."
          : over
            ? `The allowance is used up, so requests are refused until ${resets}.`
            : `${n(usage.remaining ?? 0)} left. The count starts again on ${resets}.`}
      </p>
    </div>
  );
}
