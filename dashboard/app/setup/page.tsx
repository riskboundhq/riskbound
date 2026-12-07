import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { Suspense } from "react";
import { LoginForm } from "@/app/login/login-form";
import { Loading } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { setupState } from "@/lib/api";
import { can } from "@/lib/roles";
import { readSession } from "@/lib/session";
import { AgentKeyStep, PolicyStep } from "./steps";

export const metadata: Metadata = { title: "First-run setup" };

// First-run setup for a self-hosted install (docs/adr/0017): sign in with
// the admin key the server printed, make an agent key, load a starter
// policy. Each step is an ordinary API call; this page only orders them.
export default function SetupPage() {
  return (
    <main className="flex min-h-screen justify-center px-4 py-16">
      <div className="w-full max-w-xl">
        <Image src="/riskbound-logo.png" alt="Riskbound" width={152} height={16} priority />
        <h1 className="mt-8 text-2xl font-normal">Set up Riskbound</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Three steps, and your agents can ask Riskbound before they act.
        </p>
        <Suspense fallback={<Loading rows={3} />}>
          <Steps />
        </Suspense>
      </div>
    </main>
  );
}

async function Steps() {
  const [state, session] = await Promise.all([setupState(), readSession()]);
  if (!state) {
    return <Note>Riskbound could not be reached. Check that the API is running, then reload.</Note>;
  }
  if (state.mode !== "self_host") {
    return (
      <Note>
        This server is not in self-host mode, so there is nothing to set up here.{" "}
        <Link href="/login" className="underline underline-offset-4">
          Sign in
        </Link>
        .
      </Note>
    );
  }

  const signedIn = session !== null;
  // Both steps change the install, so they are for admins. A person signed
  // in with SSO as something else is told so and not shown the forms.
  const admin = session !== null && can(session.role, "admin");
  return (
    <ol className="mt-8 grid gap-6">
      <Step n={1} title="Sign in with the admin key" done={signedIn}>
        {!state.tenant ? (
          <p className="text-sm text-muted-foreground">
            The server has not made its tenant yet. Start the API with{" "}
            <code className="font-mono text-xs">RISKBOUND_MODE=self_host</code> and an empty
            database, then reload.
          </p>
        ) : signedIn ? (
          <p className="text-sm text-muted-foreground">Signed in as {session.actor}.</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              On its first start the API printed an admin key to its logs, once. Find it with{" "}
              <code className="font-mono text-xs">
                docker compose logs api | grep &quot;Admin key&quot;
              </code>
              .
            </p>
            <LoginForm next="/setup" />
          </>
        )}
      </Step>
      <Step n={2} title="Make an agent key" done={state.agentKey}>
        {admin ? (
          <AgentKeyStep done={state.agentKey} />
        ) : (
          <Waiting>{signedIn ? "This step needs the admin role." : "Sign in first."}</Waiting>
        )}
      </Step>
      <Step n={3} title="Load the starter policy" done={state.policy}>
        {admin ? (
          <PolicyStep done={state.policy} />
        ) : (
          <Waiting>{signedIn ? "This step needs the admin role." : "Sign in first."}</Waiting>
        )}
      </Step>
      {state.done && signedIn && (
        <li className="grid gap-3 rounded-xl border border-border p-4">
          <p className="text-sm">
            Setup is done. Agents with the key can ask Riskbound before they act, and refunds follow
            the starter policy.
          </p>
          <Link href="/" className={buttonVariants({ className: "justify-self-start" })}>
            Open the dashboard
          </Link>
        </li>
      )}
    </ol>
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
    <li className="grid gap-3 rounded-xl border border-border p-4" data-testid={`setup-step-${n}`}>
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-base font-normal">
          <span className="mr-2 font-mono text-xs text-muted-foreground">{n}</span>
          {title}
        </h2>
        <span className="font-mono text-xs text-muted-foreground">{done ? "done" : "to do"}</span>
      </div>
      {children}
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-8 rounded-xl border border-border px-3 py-2 text-sm">{children}</p>;
}

function Waiting({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}
