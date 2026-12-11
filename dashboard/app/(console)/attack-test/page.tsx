import type { Metadata } from "next";
import { Suspense } from "react";
import {
  AttackBadge,
  ListAttackTest,
  PublishAttackTest,
  RunAttackTest,
} from "@/components/attack-test";
import { StatusText, type Tone } from "@/components/badges";
import { Empty, Loading, PageHeader, SectionTitle } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { badgeUrl, verifiedUrl } from "@/lib/env";
import { dateTime } from "@/lib/format";
import { can } from "@/lib/roles";
import type { AttackCheck } from "@/lib/types";

export const metadata: Metadata = { title: "Attack test" };

// Known attacks, tried against this organisation's own live policy and
// setup (ADR 0039). The server asks its policy engine and reads settings.
// It makes no decision and calls no tool.

const GROUPS: { id: AttackCheck["group"]; title: string }[] = [
  { id: "actions", title: "What an agent asks to do" },
  { id: "results", title: "What a tool sends back" },
  { id: "setup", title: "How you are set up" },
];

const STATUS: Record<AttackCheck["status"], { label: string; tone: Tone }> = {
  pass: { label: "Passed", tone: "normal" },
  fail: { label: "Failed", tone: "stop" },
  not_run: { label: "Not tried", tone: "quiet" },
};

export default function AttackTestPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Attack test"
        description="Riskbound tries a fixed list of known attacks against your live policy and setup: injected wording, secrets, a hundred times the amount, a tool no rule names. Nothing is changed and no tool is called."
      />
      <Suspense fallback={<Loading rows={8} />}>
        <Report />
      </Suspense>
    </div>
  );
}

async function Report() {
  const [{ role }, tests] = await Promise.all([requireSession(), api.attackTests()]);
  if (!can(role, "admin")) return <Empty>The attack test is for admins.</Empty>;
  if (!tests) return <Empty>This server does not have the attack test yet.</Empty>;
  const latest = tests[0];
  if (!latest) {
    return (
      <div className="space-y-4">
        <Empty>
          No attack test has been run. It takes a moment, and it starts from actions your policy
          really allowed, so it says more once your agents have acted.
        </Empty>
        <RunAttackTest first />
      </div>
    );
  }
  const { report } = latest;
  return (
    <div className="space-y-8" data-testid="attack-report">
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-border bg-card p-5">
        <div className="space-y-2">
          <p className="text-sm">
            {report.holds
              ? "Nothing that must pass failed."
              : "A check that must pass failed. The fixes are below."}
          </p>
          <p className="tabular text-xs text-muted-foreground">
            {report.passed} passed · {report.failed} failed · {report.notRun} not tried · run{" "}
            {dateTime(latest.ranAt)} by {latest.ranBy}
            {report.policyVersion !== null ? ` · policy version ${report.policyVersion}` : ""}
          </p>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            This is a fixed list of known attacks. A pass means your policy stopped these ones. It
            does not mean an agent cannot be attacked, and it is not a certification.
          </p>
        </div>
        <RunAttackTest first={false} />
      </div>

      {GROUPS.map((group) => {
        const checks = report.checks.filter((c) => c.group === group.id);
        if (checks.length === 0) return null;
        return (
          <section key={group.id}>
            <SectionTitle>{group.title}</SectionTitle>
            <ul className="divide-y divide-border rounded-xl border border-border">
              {checks.map((c, i) => (
                <li key={`${c.id}-${c.tool ?? ""}-${i}`} className="space-y-1.5 p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                    <p className="text-sm">
                      {c.title}
                      {c.tool && (
                        <span className="ml-2 font-mono text-xs text-muted-foreground">
                          {c.tool}
                        </span>
                      )}
                    </p>
                    <StatusText
                      tone={
                        c.status === "fail" && c.weight === "should"
                          ? "caution"
                          : STATUS[c.status].tone
                      }
                    >
                      {STATUS[c.status].label}
                      {c.status === "fail" && c.weight === "should" ? " (should pass)" : ""}
                    </StatusText>
                  </div>
                  <p className="text-xs text-muted-foreground">{c.detail}</p>
                  {c.fix && (
                    <p className="font-mono text-xs break-words text-foreground/80">{c.fix}</p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      <section>
        <SectionTitle>Show it to others</SectionTitle>
        <div className="space-y-3 rounded-xl border border-border bg-card p-5">
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            A buyer&apos;s security team can read this report at a link, with the server&apos;s
            signature over it. It shows the name you give, the checks and their outcomes. It names
            your tools. It shows no action, no amount and no customer of yours. The page is public:
            search engines may list it under the name you give, until you take it down.
          </p>
          {report.holds && latest.signature ? (
            <>
              <PublishAttackTest
                id={latest.id}
                published={latest.published}
                link={latest.published ? verifiedUrl(latest.published.id) : null}
              />
              {latest.published && badgeUrl(latest.published.id) && (
                <AttackBadge
                  reportUrl={verifiedUrl(latest.published.id)!}
                  badgeUrl={badgeUrl(latest.published.id)!}
                />
              )}
              {/* An older backend has no list: it leaves listedAt out. */}
              {latest.published && latest.listedAt !== undefined && (
                <ListAttackTest id={latest.id} listed={Boolean(latest.listedAt)} />
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {report.holds
                ? "This server does not sign reports, so one cannot be shown."
                : "A report can be shown once nothing that must pass fails."}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
