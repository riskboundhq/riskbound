"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { setToolExposure } from "@/app/actions/tools";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Exposure, ToolExposure } from "@/lib/types";

// What each tool exposes, for an admin to see and correct (ADR 0047).

const KINDS: { value: Exposure; label: string }[] = [
  { value: "customer", label: "Reaches a customer" },
  { value: "public", label: "Public" },
  { value: "money", label: "Moves money" },
  { value: "data", label: "Sends data out" },
];

const SOURCE: Record<ToolExposure["source"], string> = {
  set: "Set here",
  stated: "Stated by the agent's code",
  guessed: "Guessed from the name",
  none: "Not known",
};

function Boxes({ id, kinds }: { id: string; kinds: Exposure[] }) {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {KINDS.map((k) => (
        <label
          key={k.value}
          htmlFor={`${id}-${k.value}`}
          className="flex items-center gap-2 text-sm"
        >
          <input
            id={`${id}-${k.value}`}
            type="checkbox"
            name={k.value}
            defaultChecked={kinds.includes(k.value)}
            className="size-4 accent-[#ee1140]"
          />
          {k.label}
        </label>
      ))}
    </div>
  );
}

export function ToolExposureRow({ row }: { row: ToolExposure }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setToolExposure, {});
  const id = `exposure-${row.tool}`;
  return (
    <li
      className="grid gap-3 rounded-xl border border-border bg-card p-5"
      data-testid="tool-exposure"
      data-tool={row.tool}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="font-mono text-sm">{row.tool}</p>
        <p className="text-xs text-muted-foreground">
          {SOURCE[row.source]}
          {row.source === "set" && row.setBy ? ` by ${row.setBy}` : ""}
          {" · "}
          {row.decisions} decision{row.decisions === 1 ? "" : "s"} in 30 days
        </p>
      </div>
      {/* Keyed by what is stored, so a saved change shows the new boxes. */}
      <form action={action} className="grid gap-3" key={`${row.source}:${row.kinds.join(",")}`}>
        <input type="hidden" name="tool" value={row.tool} />
        <Boxes id={id} kinds={row.kinds} />
        {state.error && (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? "Saving…" : "Set for this tool"}
          </Button>
          {row.source === "set" && (
            <Button
              type="submit"
              size="sm"
              variant="outline"
              name="clear"
              value="true"
              disabled={pending}
            >
              Leave it to the agent&apos;s code
            </Button>
          )}
        </div>
      </form>
    </li>
  );
}

// For a tool that has not been used yet, or one whose name is not listed.
export function AddToolExposure() {
  const [state, action, pending] = useActionState<ActionState, FormData>(setToolExposure, {});
  return (
    <form action={action} className="grid max-w-xl gap-3" data-testid="add-tool-exposure">
      <div className="grid gap-2">
        <Label htmlFor="exposure-new-tool">Tool name</Label>
        <Input id="exposure-new-tool" name="tool" required maxLength={120} spellCheck={false} />
        <p className="text-xs text-muted-foreground">
          The name the policy sees, exactly as the agent sends it.
        </p>
      </div>
      <Boxes id="exposure-new" kinds={[]} />
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Set for this tool"}
        </Button>
      </div>
    </form>
  );
}
