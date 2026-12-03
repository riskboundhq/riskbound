import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { signOut } from "@/app/actions";
import { NavLinks, Sidebar } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { api, requireSession } from "@/lib/api";

// The shell renders at once. Anything that needs the session streams in.
export default function ConsoleLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="border-b border-sidebar-border bg-sidebar md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:border-r md:border-b-0">
        <div className="flex flex-col gap-4 p-4 md:h-full md:gap-0 md:px-3 md:py-6">
          <Link href="/" aria-label="Riskbound overview" className="px-3">
            <Image src="/riskbound-logo.png" alt="Riskbound" width={132} height={14} priority />
          </Link>
          <div className="md:mt-10">
            <Suspense fallback={<NavLinks />}>
              <Sidebar />
            </Suspense>
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <Suspense fallback={<div className="h-16 border-b border-border" />}>
          <TopBar />
        </Suspense>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 md:px-10 md:py-10">
          {children}
        </main>
      </div>
    </div>
  );
}

async function TopBar() {
  const [session, tenant] = await Promise.all([requireSession(), api.tenant()]);
  return (
    <>
      {tenant.killSwitch && (
        <div role="alert" className="bg-primary px-4 py-2 text-sm text-primary-foreground md:px-8">
          Kill switch is on. Every agent action is blocked
          {tenant.killSwitchReason ? `: ${tenant.killSwitchReason}` : "."}
        </div>
      )}
      <header className="flex h-16 items-center justify-between gap-4 border-b border-border px-4 md:px-10">
        <p className="flex min-w-0 items-center gap-2 text-sm">
          <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden />
          <span className="truncate">{tenant.name}</span>
        </p>
        <div className="flex items-center gap-2">
          <span className="hidden rounded-full border border-border px-3 py-1 text-xs text-muted-foreground sm:inline">
            {session.actor}
          </span>
          <form action={signOut}>
            <Button type="submit" variant="ghost" size="sm" className="text-muted-foreground">
              Sign out
            </Button>
          </form>
        </div>
      </header>
    </>
  );
}
