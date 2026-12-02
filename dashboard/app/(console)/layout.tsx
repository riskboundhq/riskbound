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
      <aside className="border-b border-sidebar-border bg-sidebar md:w-56 md:shrink-0 md:border-r md:border-b-0">
        <div className="flex flex-col gap-3 p-4 md:block">
          <Link href="/" aria-label="Riskbound overview">
            <Image src="/riskbound-logo.png" alt="Riskbound" width={132} height={14} priority />
          </Link>
          <div className="md:mt-8">
            <Suspense fallback={<NavLinks />}>
              <Sidebar />
            </Suspense>
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <Suspense fallback={<div className="h-14 border-b border-border" />}>
          <TopBar />
        </Suspense>
        <main className="flex-1 px-4 py-6 md:px-8">{children}</main>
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
      <header className="flex h-14 items-center justify-between gap-4 border-b border-border px-4 md:px-8">
        <p className="truncate text-sm">
          <span className="text-muted-foreground">Tenant</span> {tenant.name}
        </p>
        <div className="flex items-center gap-3">
          <span className="hidden text-sm text-muted-foreground sm:inline">{session.actor}</span>
          <form action={signOut}>
            <Button type="submit" variant="ghost" size="sm">
              Sign out
            </Button>
          </form>
        </div>
      </header>
    </>
  );
}
