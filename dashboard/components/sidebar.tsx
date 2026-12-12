"use client";

import { cn } from "cn";
import {
  Activity,
  Award,
  BadgeCheck,
  Bell,
  Bot,
  CreditCard,
  HandCoins,
  FileCheck2,
  Fingerprint,
  Inbox,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  ListTree,
  Megaphone,
  ScrollText,
  ShieldAlert,
  Siren,
  ReceiptText,
  Stamp,
  Swords,
  ShieldCheck,
  Umbrella,
  Users,
  type LucideIcon,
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
  // Only when the backend runs Enterprise single sign-on.
  ssoOnly?: boolean;
  programmeOnly?: boolean;
}

// The menu follows the path an organisation takes: what needs a person
// today, then govern what agents may do, prove that it holds, and cover
// what remains.
const GROUPS: { title: string; links: NavLink[] }[] = [
  {
    title: "Today",
    links: [
      { href: "/", label: "Overview", icon: LayoutDashboard },
      { href: "/approvals", label: "Approvals", icon: Inbox },
      { href: "/alerts", label: "Alerts", icon: Bell },
      { href: "/incidents", label: "Incidents", icon: Siren, adminOnly: true },
    ],
  },
  {
    title: "Govern",
    links: [
      { href: "/decisions", label: "Decisions", icon: ListChecks },
      { href: "/runs", label: "Runs", icon: ListTree },
      { href: "/agents", label: "Agents", icon: Bot },
      { href: "/policies", label: "Policies", icon: ScrollText },
      { href: "/exposure", label: "Exposure", icon: Megaphone, adminOnly: true },
      { href: "/keys", label: "Keys", icon: KeyRound, adminOnly: true },
      { href: "/billing", label: "Billing", icon: CreditCard, adminOnly: true },
      { href: "/people", label: "People", icon: Users },
      // Enterprise: only when the single sign-on settings page is in this
      // build. Shown to an admin, and only when the backend runs SSO.
      ...(DASHBOARD_EE
        ? [
            {
              href: "/settings/sign-in",
              label: "Single sign-on",
              icon: Fingerprint,
              adminOnly: true,
              ssoOnly: true,
            },
          ]
        : []),
    ],
  },
  {
    title: "Prove",
    links: [
      { href: "/watch", label: "Risk", icon: Activity },
      { href: "/failures", label: "Failures", icon: ShieldAlert },
      { href: "/evidence", label: "Evidence", icon: FileCheck2 },
      { href: "/standards", label: "Standards", icon: BadgeCheck },
      { href: "/attack-test", label: "Attack test", icon: Swords, adminOnly: true },
      { href: "/certification", label: "Certification", icon: Award, adminOnly: true },
      { href: "/passports", label: "Passports", icon: Stamp, adminOnly: true },
    ],
  },
  {
    title: "Cover",
    links: [
      { href: "/losses", label: "Losses", icon: ReceiptText },
      // Only where the cover programme is open (ADR 0052).
      {
        href: "/programme",
        label: "Programme",
        icon: HandCoins,
        adminOnly: true,
        programmeOnly: true,
      },
      // Enterprise: only when the Insure pages are in this build.
      ...(DASHBOARD_EE
        ? [
            { href: "/insure", label: "Insure", icon: Umbrella },
            { href: "/cover", label: "Cover", icon: ShieldCheck, adminOnly: true },
          ]
        : []),
    ],
  },
];

// The links with no active state. Rendered on its own while the current
// path and the person's role are not known yet, so the shell can prerender.
// Admin-only links are left out until the role says otherwise, and the
// single sign-on link until the backend says it runs SSO.
export function NavLinks({
  pathname,
  admin = false,
  sso = false,
  programme = false,
}: {
  pathname?: string;
  admin?: boolean;
  sso?: boolean;
  programme?: boolean;
}) {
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
          {group.links.map(({ href, label, icon: Icon, adminOnly, ssoOnly, programmeOnly }) => {
            if (adminOnly && !admin) return null;
            if (ssoOnly && !sso) return null;
            if (programmeOnly && !programme) return null;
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
export function Sidebar({
  admin,
  sso = false,
  programme = false,
}: {
  admin: boolean;
  sso?: boolean;
  programme?: boolean;
}) {
  return <NavLinks pathname={usePathname()} admin={admin} sso={sso} programme={programme} />;
}
