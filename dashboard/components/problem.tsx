// The error text under a form. Nothing when there is no error. `small` sets
// it in the smaller type used inside tables and tight rows.
export function Problem({ text, small }: { text?: string | null; small?: boolean }) {
  if (!text) return null;
  return (
    <p role="alert" className={small ? "text-xs text-destructive" : "text-sm text-destructive"}>
      {text}
    </p>
  );
}
