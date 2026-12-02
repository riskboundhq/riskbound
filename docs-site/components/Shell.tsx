"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import Search from "./Search";

export interface SidebarSection {
  title: string;
  links: { label: string; url: string; enterprise: boolean }[];
}

interface Props {
  sections: SidebarSection[];
  repoUrl: string;
  marketingUrl: string;
  children: ReactNode;
}

/** The frame around every page: top bar, sidebar, and the menu on phones. */
export default function Shell({ sections, repoUrl, marketingUrl, children }: Props) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  // Close the menu when the page changes, and on Escape.
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
  }
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.documentElement.classList.add("menu-open");
    return () => {
      document.removeEventListener("keydown", onKey);
      document.documentElement.classList.remove("menu-open");
    };
  }, [open]);

  const current = pathname.endsWith("/") ? pathname : `${pathname}/`;

  return (
    <>
      <a className="skip" href="#content">
        Skip to content
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <button
            type="button"
            className="menu-button"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="sidebar"
            onClick={() => setOpen((o) => !o)}
          >
            <span className={open ? "burger is-open" : "burger"} aria-hidden="true">
              <span />
              <span />
            </span>
          </button>
          <Link href="/" className="brand" aria-label="Riskbound documentation home">
            <Image src="/riskbound-logo.png" alt="Riskbound" width={142} height={14} priority />
            <span className="brand-docs">Docs</span>
          </Link>
          <div className="topbar-search">
            <Search />
          </div>
          <nav className="topbar-links" aria-label="Elsewhere">
            <a href={repoUrl} rel="noreferrer">
              GitHub
            </a>
            <a href={marketingUrl} rel="noreferrer">
              riskbound.ai
            </a>
          </nav>
        </div>
      </header>
      <div className="frame">
        <aside
          id="sidebar"
          className={open ? "sidebar is-open" : "sidebar"}
          aria-label="Documentation"
        >
          <nav>
            {sections.map((section) => (
              <div key={section.title} className="side-section">
                <p className="side-title">{section.title}</p>
                <ul>
                  {section.links.map((link) => {
                    const active = link.url === current;
                    return (
                      <li key={link.url}>
                        <Link
                          href={link.url}
                          className={active ? "side-link is-active" : "side-link"}
                          aria-current={active ? "page" : undefined}
                        >
                          <span>{link.label}</span>
                          {link.enterprise ? (
                            <span className="side-ee" title="Includes Enterprise features">
                              EE
                            </span>
                          ) : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            <div className="side-foot">
              <a href={repoUrl} rel="noreferrer">
                GitHub
              </a>
              <a href={marketingUrl} rel="noreferrer">
                riskbound.ai
              </a>
            </div>
          </nav>
        </aside>
        <button
          type="button"
          className={open ? "scrim is-open" : "scrim"}
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => setOpen(false)}
        />
        <div className="main">{children}</div>
      </div>
    </>
  );
}
