import Link from "next/link";
import { api, requireSession } from "@/lib/api";
import { DASHBOARD_EE } from "@/lib/edition";
import { can } from "@/lib/roles";
import type { DecisionRow } from "@/lib/types";

// Where an organisation stands, as four steps on the Overview: its agents
// are connected, a policy governs them, an attack test shows the policy
// holds, and cover. Each step reads the organisation's own state, so a
// step done with the CLI or the API shows as done here.
//
// The fourth step is honest about today: cover is recorded here in the
// Enterprise edition, and is not sold from this page.

type State = "done" | "next" | "later";

interface StepView {
  title: string;
  state: State;
  // What is true now, in a few words.
  now: string;
  // Where to go to move this step on. Left out when there is nothing to do.
  href?: string;
  action?: string;
}

export async function Journey() {
  const [{ role }, agents, policies, latest, tests] = await Promise.all([
    requireSession(),
    api.agents().catch(() => null),
    api.policies().catch(() => null),
    api.decisions({ limit: 1 }).catch(() => null),
    api.attackTests().catch(() => null),
  ]);
  // If the basics could not be read, say nothing rather than guess.
  if (!agents || !policies || !latest) return null;

  const admin = can(role, "admin");
  const connected = agents.length > 0 && latest.length > 0;
  const governed = policies.some((p) => p.active);
  const lastTest = tests?.[0] ?? null;
  const proven = Boolean(lastTest?.report.holds);

  const steps: StepView[] = [
    {
      title: "Connect",
      state: connected ? "done" : "next",
      now: connected
        ? `${agents.length} agent${agents.length === 1 ? "" : "s"} checked by Riskbound`
        : agents.length > 0
          ? "An agent is added. No action has been checked yet"
          : "No agent yet",
      href: connected ? undefined : "/agents",
      action: "Add an agent",
    },
    {
      title: "Govern",
      state: governed ? "done" : connected ? "next" : "later",
      now: governed ? "A policy is live" : "No policy is live, so every action is blocked",
      href: governed ? undefined : "/policies",
      action: "Make a policy live",
    },
    {
      title: "Prove",
      state: proven ? "done" : governed ? "next" : "later",
      now: proven
        ? "The last attack test held"
        : tests === null
          ? "An admin can run the attack test and see its result"
          : lastTest
            ? `The last attack test found ${lastTest.report.failed} gap${lastTest.report.failed === 1 ? "" : "s"}`
            : "No attack test has been run",
      // The attack test page is for admins.
      href: proven || !admin ? undefined : "/attack-test",
      action: lastTest ? "See what failed" : "Run the attack test",
    },
    {
      title: "Cover",
      state: "later",
      // Enterprise records the terms of a cover a provider agreed. Nothing
      // is sold from here in any edition.
      now: DASHBOARD_EE
        ? "The terms of a cover are recorded on the Cover page"
        : "Cover is not open from here yet",
    },
  ];

  return (
    <section aria-label="Where you stand" data-testid="journey">
      <ol className="grid gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4">
        {steps.map((s, i) => (
          <li key={s.title} className="grid content-start gap-2 bg-card p-5" data-state={s.state}>
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-medium text-muted-foreground">
                <span className="mr-2 font-mono">{String(i + 1).padStart(2, "0")}</span>
                {s.title}
              </p>
              <Mark state={s.state} />
            </div>
            <p className="text-sm">{s.now}</p>
            {s.state === "next" && s.href && (
              <Link href={s.href} className="text-sm underline underline-offset-4">
                {s.action} →
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Mark({ state }: { state: State }) {
  if (state === "done") {
    return <span className="font-mono text-xs text-muted-foreground">done</span>;
  }
  if (state === "next") {
    return (
      <span className="rounded-full bg-primary px-2 py-0.5 font-mono text-[11px] text-primary-foreground">
        next
      </span>
    );
  }
  return <span className="font-mono text-xs text-muted-foreground/60">later</span>;
}

// Which of the latest decisions reach a customer or the public, and how
// many of those ran with no person in the way (ADR 0047). It reads the
// last hundred decisions, and says so.
const LOOK_BACK = 100;
const outward = (d: DecisionRow) =>
  Boolean(d.exposure?.includes("customer") || d.exposure?.includes("public"));

export async function Exposed() {
  const rows = await api.decisions({ limit: LOOK_BACK }).catch(() => null);
  // An older server sends no exposure: say nothing.
  if (!rows || rows.length === 0 || rows.every((d) => d.exposure === undefined)) return null;

  const reach = rows.filter(outward);
  const alone = reach.filter((d) => d.outcome === "allow");
  const money = rows.filter((d) => d.exposure?.includes("money"));
  const data = rows.filter((d) => d.exposure?.includes("data"));
  const unknown = rows.filter((d) => (d.exposure?.length ?? 0) === 0);

  return (
    <section
      aria-labelledby="exposed"
      data-testid="exposed"
      className="rounded-xl border border-border bg-card p-5"
    >
      <h2 id="exposed" className="text-lg font-normal">
        What your agents put in front of people
      </h2>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        Of the last {rows.length} decisions. An action that a customer or the public will read
        carries your name, whatever its size.
      </p>
      <dl className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Count
          n={reach.length}
          label="reached a customer or the public"
          href="/decisions?exposure=customer"
        />
        <Count
          n={alone.length}
          label="of those ran with no person in the way"
          warn={alone.length > 0}
        />
        <Count n={money.length} label="moved money" href="/decisions?exposure=money" />
        <Count n={data.length} label="sent data out" href="/decisions?exposure=data" />
      </dl>
      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        {unknown.length > 0 &&
          `${unknown.length} said nothing about what they expose and had a name Riskbound could not read. `}
        Most of this is read from each tool&apos;s name, which is a guess. An admin can set what
        each tool exposes on the{" "}
        <Link href="/exposure" className="underline underline-offset-4">
          Exposure
        </Link>{" "}
        page. A policy rule can send anything a person outside will read to an approver:{" "}
        <code className="font-mono">context.exposure.outward</code>.
      </p>
    </section>
  );
}

function Count({
  n,
  label,
  href,
  warn,
}: {
  n: number;
  label: string;
  href?: string;
  warn?: boolean;
}) {
  const body = (
    <>
      <dd className={`font-heading tabular text-3xl font-light ${warn ? "text-[#e2c27d]" : ""}`}>
        {n}
      </dd>
      <dt className="mt-1 text-xs text-muted-foreground">{label}</dt>
    </>
  );
  return (
    <div className="flex flex-col-reverse">
      {href && n > 0 ? (
        <Link href={href} className="flex flex-col-reverse hover:opacity-80">
          {body}
        </Link>
      ) : (
        body
      )}
    </div>
  );
}
