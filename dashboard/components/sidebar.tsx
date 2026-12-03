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
      { href: "/keys", label: "Keys", icon: KeyRound },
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
// path is not known yet, so the shell can prerender.
export function NavLinks({ pathname }: { pathname?: string }) {
  return (
    <nav
      aria-label="Main"
      className="-mx-1 flex gap-1 overflow-x-auto px-1 md:mx-0 md:flex-col md:gap-6 md:px-0"
    >
      {GROUPS.map((group) => (
        <div key={group.title} className="flex gap-1 md:flex-col md:gap-0.5">
          <p className="hidden px-3 pb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground/70 md:block">
            {group.title}
          </p>
          {group.links.map(({ href, label, icon: Icon }) => {
            const active =
              pathname !== undefined &&
              (href === "/" ? pathname === "/" : pathname.startsWith(href));
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm transition-colors",
                  active
                    ? "bg-white/[0.06] text-foreground"
                    : "text-muted-foreground hover:bg-white/[0.03] hover:text-foreground",
                )}
              >
                {active && (
                  <span
                    aria-hidden
                    className="absolute top-1.5 bottom-1.5 left-0 hidden w-0.5 rounded-full bg-primary md:block"
                  />
                )}
                <Icon
                  className={cn("size-4", active ? "text-primary" : "opacity-70")}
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
export function Sidebar() {
  return <NavLinks pathname={usePathname()} />;
}
