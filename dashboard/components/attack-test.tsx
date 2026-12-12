"use client";

import { useActionState, useState } from "react";
import type { ActionState } from "@/app/actions";
import { listAttackTest, publishAttackTest, runAttackTest } from "@/app/actions/attack-test";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";

export function RunAttackTest({ first }: { first: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(runAttackTest, {});
  return (
    <form action={action} className="flex items-center gap-3">
      {state.error && (
        <span role="alert" className="text-xs text-destructive">
          {state.error}
        </span>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "Running" : first ? "Run the attack test" : "Run it again"}
      </Button>
    </form>
  );
}

// Shows a report to people outside, or takes it down. Only offered for a
// report where nothing that must pass failed.
export function PublishAttackTest({
  id,
  published,
  link,
}: {
  id: string;
  published: { id: string; name: string } | null;
  link: string | null;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(publishAttackTest, {});
  if (published) {
    return (
      <form action={action} className="space-y-3" data-testid="attack-published">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="unpublish" value="true" />
        <p className="text-sm">
          Shown on a public page, as <span className="font-medium">{published.name}</span>. Anyone
          with the link can read it, and search engines may list it.
        </p>
        {link && <p className="font-mono text-xs break-all text-muted-foreground">{link}</p>}
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          Take it down
        </Button>
        {state.error && (
          <p role="alert" className="text-xs text-destructive">
            {state.error}
          </p>
        )}
      </form>
    );
  }
  return (
    <form action={action} className="space-y-3" data-testid="attack-publish">
      <input type="hidden" name="id" value={id} />
      <label className="block space-y-1.5">
        <span className="text-xs text-muted-foreground">
          The name to show with it, such as your company or product
        </span>
        <input
          name="name"
          required
          minLength={2}
          maxLength={80}
          autoComplete="off"
          className="block h-9 w-full max-w-sm rounded-md border border-border bg-background px-3 text-sm"
        />
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {pending ? "Publishing" : "Show this report to others"}
      </Button>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}

// Whether the published report is in the public list (ADR 0045). Separate
// from publishing: a link is for the people you send it to, the list is for
// everyone.
export function ListAttackTest({ id, listed }: { id: string; listed: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(listAttackTest, {});
  return (
    <form
      action={action}
      className="space-y-3 border-t border-border pt-4"
      data-testid="attack-list"
    >
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="on" value={listed ? "false" : "true"} />
      <p className="text-sm">
        {listed
          ? "This report is in the public list of attack tests."
          : "This report is not in the public list. Only people you send the link to can find it."}
      </p>
      <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
        The list shows the name you gave, the date and the totals, to anyone, with a link to this
        report. It also says when your live policy is no longer the one that was tested. One report
        of yours is listed at a time. Being listed is not a certification.
      </p>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {listed ? "Take it off the list" : "Add it to the public list"}
      </Button>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}

// The badge for a published report, and the snippet that puts it on the
// organisation's own site, linked to the report. The image is drawn from
// the report as it stands, so it turns grey if the report is taken down.
const SHAPES = {
  emblem: { label: "Shield", width: 150, height: 177 },
  strip: { label: "Strip", width: 264, height: 56 },
} as const;
type Shape = keyof typeof SHAPES;
type Ground = "dark" | "light";

const CHOICE = "rounded-md border px-2.5 py-1 text-xs";
const chosen = (on: boolean) =>
  on
    ? `${CHOICE} border-foreground/60 text-foreground`
    : `${CHOICE} border-border text-muted-foreground hover:text-foreground`;

export function AttackBadge({
  reportUrl,
  badgeUrl,
  alt = "Riskbound attack test: held",
  about = "It links to this report and is drawn from it each time it is shown. If you take the report down, the badge turns grey and says there is no report. It says attack test, because that is what this is: a test you ran on yourself, not a certification.",
}: {
  reportUrl: string;
  badgeUrl: string;
  // For another badge drawn the same way, such as the certificate's.
  alt?: string;
  about?: string;
}) {
  const [shape, setShape] = useState<Shape>("emblem");
  const [ground, setGround] = useState<Ground>("dark");
  const { width, height } = SHAPES[shape];
  // The defaults are left out of the address, so the plain one stays short.
  const query = [shape === "strip" ? "style=strip" : "", ground === "light" ? "theme=light" : ""]
    .filter(Boolean)
    .join("&");
  const src = query ? `${badgeUrl}?${query}` : badgeUrl;
  const snippet = `<a href="${reportUrl}"><img src="${src.replace(/&/g, "&amp;")}" alt="${alt}" width="${width}" height="${height}"></a>`;
  return (
    <div className="space-y-4 border-t border-border pt-4" data-testid="attack-badge">
      <div>
        <p className="text-sm">A badge for your own website</p>
        <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">{about}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(SHAPES) as Shape[]).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={s === shape}
            onClick={() => setShape(s)}
            className={chosen(s === shape)}
          >
            {SHAPES[s].label}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-border" aria-hidden />
        {(["dark", "light"] as Ground[]).map((g) => (
          <button
            key={g}
            type="button"
            aria-pressed={g === ground}
            onClick={() => setGround(g)}
            className={chosen(g === ground)}
          >
            {g === "dark" ? "For a dark page" : "For a light page"}
          </button>
        ))}
      </div>
      <div
        className="flex min-h-52 items-center justify-center rounded-lg border border-border p-6"
        style={{ background: ground === "dark" ? "#000" : "#f6f3f0" }}
      >
        {/* A plain img: the badge is an image on another site, as it will
            be on theirs. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="Riskbound attack test badge" width={width} height={height} />
      </div>
      <div className="space-y-2">
        <code
          data-testid="attack-badge-snippet"
          className="block rounded-md bg-muted p-3 font-mono text-xs break-all select-all"
        >
          {snippet}
        </code>
        <CopyButton value={snippet} label="Copy the snippet" />
      </div>
    </div>
  );
}
