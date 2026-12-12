import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { signOut } from "@/app/actions";
import { NavLinks, Sidebar } from "@/components/sidebar";
import { api, backendEdition, requireSession } from "@/lib/api";
import { DASHBOARD_EE } from "@/lib/edition";
import { can, roleLabel } from "@/lib/roles";

// The shell renders at once. Anything that needs the session streams in.
// One surface: the sidebar and the page share the same black, with no rule
// between them. The top bar sits in the page's own column.
export default function ConsoleLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0">
        <div className="flex flex-col gap-5 px-4 pt-6 pb-2 md:h-full md:gap-0 md:px-5 md:py-8">
          <Link href="/" aria-label="Riskbound overview" className="px-3">
            <Image src="/riskbound-logo.png" alt="Riskbound" width={128} height={14} priority />
          </Link>
          <div className="md:mt-12">
            <Suspense fallback={<NavLinks />}>
              <Nav />
            </Suspense>
          </div>
        </div>
      </aside>
      <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-1 flex-col px-4 md:px-10">
        <Suspense fallback={<div className="h-20" />}>
          <TopBar />
        </Suspense>
        <main className="flex-1 pt-6 pb-16">{children}</main>
      </div>
    </div>
  );
}

// The links depend on the role, so they wait for the session. The single
// sign-on settings link is for an admin, in a build with the Enterprise
// pages, on a backend that runs SSO. Nobody else is asked about the edition.
async function Nav() {
  const { role } = await requireSession();
  const admin = can(role, "admin");
  const sso =
    DASHBOARD_EE && admin ? ((await backendEdition())?.features.includes("sso") ?? false) : false;
  // The cover programme is in the menu only where it is open, or where
  // this organisation joined it before it closed.
  const state = admin ? await api.programme() : null;
  const programme = Boolean(state?.open || state?.enrolment);
  return <Sidebar admin={admin} sso={sso} programme={programme} />;
}

async function TopBar() {
  const [session, tenant] = await Promise.all([requireSession(), api.tenant()]);
  return (
    <>
      {tenant.killSwitch && (
        <div
          role="alert"
          className="mt-4 border-l-2 border-primary py-1 pl-4 text-sm text-[#ef8597]"
        >
          Kill switch is on. Every agent action is blocked
          {tenant.killSwitchReason ? `: ${tenant.killSwitchReason}` : "."}
        </div>
      )}
      <header className="flex h-20 items-center justify-between gap-4 md:pt-2">
        <p className="truncate text-sm text-muted-foreground">{tenant.name}</p>
        <div className="flex items-center gap-5 text-sm">
          <span className="hidden text-muted-foreground sm:inline">{session.actor}</span>
          {/* A person who is not an admin sees what they are signed in as. */}
          {session.kind !== "key" && !can(session.role, "admin") && (
            <span
              data-testid="session-role"
              className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground"
            >
              {roleLabel(session.role)}
            </span>
          )}
          <form action={signOut}>
            <button
              type="submit"
              className="text-muted-foreground transition-colors hover:text-foreground"
            >
              Sign out
            </button>
          </form>
        </div>
      </header>
    </>
  );
}
