import Link from "next/link";
import type { ReactNode } from "react";
import { AgentKeyStep, PolicyStep } from "@/app/setup/steps";
import { CopyButton } from "@/components/copy-button";
import { SampleChecks } from "@/components/sample-checks";
import { api, requireSession } from "@/lib/api";
import { publicApiUrl } from "@/lib/env";
import { can } from "@/lib/roles";

const DOCS = "https://docs.riskbound.ai";

// The first-run steps, on the Overview until an organisation's first action
// has been checked: an agent with a key, a live policy, then the check in
// the agent's own code. It reads the organisation's own state each time, so
// a step done any other way, with the CLI or the API, shows as done here.
//
// The same on a hosted service and on a self-hosted one. Each step is an
// ordinary API call that an admin could make by hand.
export async function GetStarted() {
  const [{ role }, agents, keys, policies, latest] = await Promise.all([
    requireSession(),
    api.agents().catch(() => null),
    api.keys().catch(() => null),
    api.policies().catch(() => null),
    api.decisions({ limit: 1 }).catch(() => null),
  ]);
  // If anything could not be read, say nothing rather than guess.
  if (!agents || !keys || !policies || !latest) return null;

  const hasAgent = agents.length > 0;
  const hasKey = keys.some((k) => k.role !== "admin" && !k.revokedAt);
  const hasPolicy = policies.some((p) => p.active);
  const hasAction = latest.length > 0;
  if (hasAgent && hasKey && hasPolicy && hasAction) return null;

  const admin = can(role, "admin");
  const agent = agents[0]?.key ?? "support-bot";
  const url = publicApiUrl();
  const exports = `export RISKBOUND_URL=${url ?? "<your Riskbound API address>"}\nexport RISKBOUND_API_KEY=<the agent key from step 1>`;

  return (
    <section
      aria-labelledby="get-started"
      data-testid="get-started"
      className="rounded-xl border border-border bg-card p-5"
    >
      <h2 id="get-started" className="text-lg font-normal">
        Get your first action checked
      </h2>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        Three steps. This box goes away once Riskbound has checked one action from your agent.
      </p>
      <ol className="mt-5 grid gap-4">
        <Step n={1} title="Add your agent and make its key" done={hasAgent && hasKey}>
          {admin ? <AgentKeyStep done={hasAgent && hasKey} /> : <NeedsAdmin />}
        </Step>
        <Step n={2} title="Make a policy live" done={hasPolicy}>
          {admin ? <PolicyStep done={hasPolicy} /> : <NeedsAdmin />}
          {hasPolicy && admin && <SampleChecks agent={agent} />}
        </Step>
        <Step n={3} title="Put the check in your agent" done={hasAction}>
          <p className="text-sm text-muted-foreground">
            Give your agent&apos;s code these two values, add the SDK, and wrap one action in a
            guard. The{" "}
            <a href={DOCS} className="underline underline-offset-4">
              guide
            </a>{" "}
            has the few lines for TypeScript and Python. With the gateway there is no code change:
            see the guide&apos;s gateway page.
          </p>
          <div className="flex flex-wrap items-start gap-2">
            <pre
              data-testid="first-run-exports"
              className="min-w-0 flex-1 overflow-x-auto rounded bg-muted px-3 py-2 font-mono text-xs"
            >
              {exports}
            </pre>
            <CopyButton value={exports} />
          </div>
          <pre className="overflow-x-auto rounded bg-muted px-3 py-2 font-mono text-xs">
            npm install @riskbound/sdk{"\n"}pip install riskbound
          </pre>
          <p className="text-sm text-muted-foreground">
            Waiting for the first checked action. It will show under{" "}
            <Link href="/decisions" className="underline underline-offset-4">
              Decisions
            </Link>
            , and this page updates by itself.
          </p>
        </Step>
      </ol>
    </section>
  );
}

function Step({
  n,
  title,
  done,
  children,
}: {
  n: number;
  title: string;
  done: boolean;
  children: ReactNode;
}) {
  return (
    <li className="grid gap-3 rounded-xl border border-border p-4" data-testid={`first-run-${n}`}>
      <div className="flex items-center justify-between gap-4">
        <h3 className="text-base font-normal">
          <span className="mr-2 font-mono text-xs text-muted-foreground">{n}</span>
          {title}
        </h3>
        <span className="font-mono text-xs text-muted-foreground">{done ? "done" : "to do"}</span>
      </div>
      {children}
    </li>
  );
}

function NeedsAdmin() {
  return <p className="text-sm text-muted-foreground">This step needs the admin role.</p>;
}
