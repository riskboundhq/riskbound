import type { Finding } from "@/lib/types";

// What content screening found in an action (ADR 0027), in plain words.
// It shows the kind and the place, never the text that matched.

const LABELS: Record<string, string> = {
  secret_private_key: "Private key",
  secret_cloud_key: "Cloud key",
  secret_api_token: "API token",
  secret_jwt: "Sign-in token",
  pii_email: "Email address",
  pii_phone: "Phone number",
  pii_card: "Card number",
  pii_iban: "Bank account (IBAN)",
  pii_ssn: "Social security number",
  injection_override: "Tries to override instructions",
  injection_system_prompt: "Asks for the system prompt",
  injection_role: "Tries to change the model's role",
  injection_hidden_text: "Hidden text",
  wording_commitment: "Makes a promise",
  wording_admission: "Admits fault",
  wording_abuse: "Abusive wording",
};

// Secrets and injected wording are what a person most needs to see first.
const tone = (code: string) =>
  code.startsWith("pii_")
    ? "border-border text-muted-foreground"
    : "border-amber-400/40 text-amber-200";

// "params.note" reads as "in note"; "text.output" as "in output".
const place = (where: string) => where.replace(/^(params|text)\./, "");

// `items` is missing when the API is older than this dashboard. `label` and
// `note` change the wording where the findings are not about an action whose
// text is never kept, such as a step of a run.
export function Findings({
  items,
  className,
  label = "Found in this action",
  note = "The text itself is not kept.",
}: {
  items?: Finding[];
  className?: string;
  label?: string;
  note?: string;
}) {
  if (!items || items.length === 0) return null;
  return (
    <ul aria-label={label} className={`flex flex-wrap gap-1.5 ${className ?? ""}`}>
      {items.map((f) => (
        <li
          key={`${f.code}:${f.where}`}
          title={`Content screening found this in ${f.where}. ${note}`}
          className={`max-w-72 truncate rounded-md border px-2 py-0.5 text-xs ${tone(f.code)}`}
        >
          {LABELS[f.code] ?? f.code}
          {f.count > 1 ? ` x${f.count}` : ""}
          <span className="opacity-70"> in {place(f.where)}</span>
        </li>
      ))}
    </ul>
  );
}
