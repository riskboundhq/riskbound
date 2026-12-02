"use client";

import MiniSearch, { type SearchResult } from "minisearch";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SearchSection } from "@/lib/content";

// MiniSearch needs an id on each document; the index file has none.
type Section = SearchSection & { id: number };

type Hit = SearchResult & Section;

// The index is a static file made at build time (app/search-index.json).
// It is fetched the first time search opens, and searched in the browser.
let indexPromise: Promise<MiniSearch<Section>> | null = null;
function loadIndex() {
  indexPromise ??= fetch("/search-index.json")
    .then((r) => {
      if (!r.ok) throw new Error(`search index: HTTP ${r.status}`);
      return r.json() as Promise<Omit<Section, "id">[]>;
    })
    .then((docs) => {
      const ms = new MiniSearch<Section>({
        fields: ["heading", "page", "text"],
        storeFields: ["url", "page", "heading", "text"],
        searchOptions: {
          boost: { heading: 3, page: 2 },
          prefix: true,
          fuzzy: 0.15,
          combineWith: "AND",
        },
      });
      ms.addAll(docs.map((d, id) => ({ ...d, id })));
      return ms;
    })
    .catch((err) => {
      indexPromise = null;
      throw err;
    });
  return indexPromise;
}

/** A short piece of text around the first word that matched, with it marked. */
function snippet(text: string, terms: string[]): ReactNode {
  const lower = text.toLowerCase();
  let at = -1;
  let len = 0;
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i !== -1 && (at === -1 || i < at)) {
      at = i;
      len = t.length;
    }
  }
  if (at === -1) return text.slice(0, 140) + (text.length > 140 ? "…" : "");
  const start = Math.max(0, at - 60);
  const end = Math.min(text.length, at + len + 90);
  return (
    <>
      {start > 0 ? "…" : ""}
      {text.slice(start, at)}
      <mark>{text.slice(at, at + len)}</mark>
      {text.slice(at + len, end)}
      {end < text.length ? "…" : ""}
    </>
  );
}

export default function Search() {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState<MiniSearch<Section> | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(0);

  const open = useCallback(() => {
    dialog.current?.showModal();
    input.current?.select();
    loadIndex().then(setIndex, () => setFailed(true));
  }, []);
  const close = useCallback(() => dialog.current?.close(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        open();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const hits = useMemo(() => {
    if (!index || query.trim().length < 2) return [];
    let found = index.search(query) as Hit[];
    if (!found.length) found = index.search(query, { combineWith: "OR" }) as Hit[];
    // At most two sections per page, so one long page does not fill the list.
    const perPage = new Map<string, number>();
    return found
      .filter((hit) => {
        const n = (perPage.get(hit.page) ?? 0) + 1;
        perPage.set(hit.page, n);
        return n <= 2;
      })
      .slice(0, 12);
  }, [index, query]);

  const go = (hit: Hit | undefined) => {
    if (!hit) return;
    close();
    setQuery("");
    router.push(hit.url);
  };

  return (
    <>
      <button type="button" className="search-button" onClick={open} aria-label="Search the docs">
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <span className="search-label">Search</span>
        <kbd className="search-kbd">⌘K</kbd>
      </button>
      <dialog
        ref={dialog}
        className="search-dialog"
        aria-label="Search the docs"
        onClick={(e) => e.target === dialog.current && close()}
      >
        <div className="search-panel">
          <div className="search-field">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M11 11l3.5 3.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
            <input
              ref={input}
              type="search"
              placeholder="Search the docs"
              aria-label="Search the docs"
              aria-controls="search-results"
              aria-activedescendant={hits[selected] ? `hit-${selected}` : undefined}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelected(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSelected((s) => Math.min(s + 1, hits.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSelected((s) => Math.max(s - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  go(hits[selected]);
                }
              }}
            />
            <button type="button" className="search-close" onClick={close}>
              Esc
            </button>
          </div>
          <ul id="search-results" className="search-results" role="listbox" aria-label="Results">
            {failed ? (
              <li className="search-empty">
                Search could not load. Reload the page and try again.
              </li>
            ) : !index && query ? (
              <li className="search-empty">Loading…</li>
            ) : query.trim().length >= 2 && hits.length === 0 ? (
              <li className="search-empty">No results for “{query}”.</li>
            ) : (
              hits.map((hit, i) => (
                <li
                  key={hit.id}
                  id={`hit-${i}`}
                  role="option"
                  aria-selected={i === selected}
                  className={i === selected ? "hit is-selected" : "hit"}
                  onMouseEnter={() => setSelected(i)}
                  onClick={() => go(hit)}
                >
                  <span className="hit-page">
                    {hit.page}
                    {hit.heading ? <span className="hit-heading"> / {hit.heading}</span> : null}
                  </span>
                  <span className="hit-text">{snippet(hit.text, hit.terms)}</span>
                </li>
              ))
            )}
          </ul>
          <p className="search-foot">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> to move
            </span>
            <span>
              <kbd>Enter</kbd> to open
            </span>
          </p>
        </div>
      </dialog>
    </>
  );
}
