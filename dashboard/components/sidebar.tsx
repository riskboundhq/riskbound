"use client";

import { cn } from "cn";
import {
  Activity,
  BadgeCheck,
  Bot,
  FileCheck2,
  Inbox,
  KeyRound,
  LayoutDashboard,
  type LucideIcon,
  ListChecks,
  ListTree,
  ScrollText,
  ShieldAlert,
  Umbrella,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { DASHBOARD_EE } from "@/lib/edition";

interface NavLink {
  href: string;
  label: string;
  icon: LucideIcon;
  // Only an admin may open it, so nobody else is offered it.
  adminOnly?: boolean;
}

// The same three jobs as the product: operate the agents day to day, watch
// how they behave, govern what they may do, and prove it to others.
const GROUPS: { title: string; links: NavLink[] }[] = [
  {
    title: "Operate",
    links: [
      { href: "/", label: "Overview", icon: LayoutDashboard },
      { href: "/approvals", label: "Approvals", icon: Inbox },
      { href: "/decisions", label: "Decisions", icon: ListChecks },
      { href: "/runs", label: "Runs", icon: ListTree },
    ],
  },
  {
    title: "Watch",
    links: [
      { href: "/agents", label: "Agents", icon: Bot },
      { href: "/watch", label: "Risk", icon: Activity },
      { href: "/failures", label: "Failures", icon: ShieldAlert },
    ],
  },
  {
    title: "Govern",
    links: [
      { href: "/policies", label: "Policies", icon: ScrollText },
      { href: "/keys", label: "Keys", icon: KeyRound, adminOnly: true },
    ],
  },
  {
    title: "Prove",
    links: [
      { href: "/evidence", label: "Evidence", icon: FileCheck2 },
      { href: "/standards", label: "Standards", icon: BadgeCheck },
      // Enterprise: only when the Insure pages are in this build.
      ...(DASHBOARD_EE ? [{ href: "/insure", label: "Insure", icon: Umbrella }] : []),
    ],
  },
];

// The links with no active state. Rendered on its own while the current
// path and the person's role are not known yet, so the shell can prerender.
// Admin-only links are left out until the role says otherwise.
export function NavLinks({ pathname, admin = false }: { pathname?: string; admin?: boolean }) {
  return (
    <nav
      aria-label="Main"
      className="-mx-1 flex gap-1 overflow-x-auto px-1 md:mx-0 md:flex-col md:gap-6 md:px-0"
    >
      {GROUPS.map((group) => (
        <div key={group.title} className="flex gap-1 md:flex-col md:gap-0.5">
          <p className="hidden px-3 pb-2 text-[11px] text-muted-foreground/60 md:block">
            {group.title}
          </p>
          {group.links.map(({ href, label, icon: Icon, adminOnly }) => {
            if (adminOnly && !admin) return null;
            const active =
              pathname !== undefined &&
              (href === "/" ? pathname === "/" : pathname.startsWith(href));
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex shrink-0 items-center gap-3 px-3 py-1.5 text-sm transition-colors outline-none focus-visible:underline focus-visible:underline-offset-4",
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon
                  className={cn("size-4", active ? "opacity-100" : "opacity-60")}
                  strokeWidth={1.5}
                  aria-hidden
                />
                {label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

// Reads the current path to mark the active link. Must sit inside Suspense.
export function Sidebar({ admin }: { admin: boolean }) {
  return <NavLinks pathname={usePathname()} admin={admin} />;
}
