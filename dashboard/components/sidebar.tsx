"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";
import { DASHBOARD_EE } from "@/lib/edition";

const LINKS = [
  { href: "/", label: "Overview" },
  { href: "/approvals", label: "Approvals" },
  { href: "/decisions", label: "Decisions" },
  { href: "/agents", label: "Agents" },
  { href: "/watch", label: "Watch" },
  { href: "/failures", label: "Failures" },
  { href: "/policies", label: "Policies" },
  { href: "/keys", label: "Keys" },
  { href: "/evidence", label: "Evidence" },
  { href: "/standards", label: "Standards" },
  // Enterprise: only when the Insure pages are in this build.
  ...(DASHBOARD_EE ? [{ href: "/insure", label: "Insure" }] : []),
];

// The links with no active state. Rendered on its own while the current
// path is not known yet, so the shell can prerender.
export function NavLinks({ pathname }: { pathname?: string }) {
  return (
    <nav
      aria-label="Main"
      className="-mx-1 flex gap-1 overflow-x-auto px-1 md:mx-0 md:flex-col md:px-0"
    >
      {LINKS.map((link) => {
        const active =
          pathname !== undefined &&
          (link.href === "/" ? pathname === "/" : pathname.startsWith(link.href));
        return (
          <Link
            key={link.href}
            href={link.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "shrink-0 rounded-md px-3 py-2 text-sm transition-colors",
              active
                ? "bg-sidebar-accent text-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
            )}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}

// Reads the current path to mark the active link. Must sit inside Suspense.
export function Sidebar() {
  return <NavLinks pathname={usePathname()} />;
}
