import { CopyButton } from "@/components/copy-button";

// A key just made. Shown this once: the backend keeps only its hash.
export function NewKey({ name, value }: { name: string; value: string }) {
  return (
    <div role="status" className="grid gap-2 rounded-md border border-amber-400/40 p-4">
      <p className="text-sm">
        <span className="text-muted-foreground">New key</span> {name}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code
          data-testid="new-key"
          className="min-w-0 flex-1 rounded bg-muted px-2 py-1.5 font-mono text-xs break-all select-all"
        >
          {value}
        </code>
        <CopyButton value={value} />
      </div>
      <p className="text-xs text-muted-foreground">
        Copy it now. It is not shown again, and nobody can read it back. Lost keys are revoked and
        made again.
      </p>
    </div>
  );
}
