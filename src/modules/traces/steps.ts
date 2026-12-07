import { canonicalJson, sha256 } from '../../common/hash';
import type { RunStatus, StepKind, StepSource, StepText } from '../../db/schema';

// The shape of a run and its steps, and the digest that seals a closed run.
// Pure: no database, no clock. See docs/adr/0029.

export const STEP_KINDS = [
  'model',
  'retrieval',
  'tool',
  'guardrail',
  'agent',
  'other',
] as const satisfies readonly StepKind[];

// The only attributes a step may carry. Anything else is dropped, so a step
// cannot become a place to put prompts, documents or customer data.
export const STEP_ATTRIBUTES = [
  'model',
  'provider',
  'input_tokens',
  'output_tokens',
  'doc_count',
  'tool',
  'error_type',
] as const;

const NUMERIC = new Set<string>(['input_tokens', 'output_tokens', 'doc_count']);

// Keeps the allowed attributes with values of the right kind, and counts
// what it dropped.
export function cleanAttributes(raw: Record<string, unknown>): {
  attrs: Record<string, string | number>;
  dropped: number;
} {
  const attrs: Record<string, string | number> = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(raw)) {
    const allowed = (STEP_ATTRIBUTES as readonly string[]).includes(key);
    if (
      allowed &&
      NUMERIC.has(key) &&
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value >= 0
    ) {
      attrs[key] = value;
    } else if (
      allowed &&
      !NUMERIC.has(key) &&
      typeof value === 'string' &&
      value.length <= 120
    ) {
      attrs[key] = value;
    } else {
      dropped++;
    }
  }
  return { attrs, dropped };
}

// A step as it is stored and as it is hashed.
export interface StoredStep {
  id: string;
  parentId: string | null;
  seq: number;
  kind: StepKind;
  name: string;
  status: 'ok' | 'error';
  startedAt: Date;
  endedAt: Date;
  attrs: Record<string, string | number>;
  io: StepText[];
  source: StepSource;
  apiKeyId: string;
  // What screening found in the texts the step sent, or null.
  screening?: Record<string, unknown> | null;
}

export interface RunHeader {
  id: string;
  agent: string;
  name: string | null;
  status: RunStatus;
  startedAt: Date;
  endedAt: Date;
}

export const RUN_DIGEST_METHOD = 'r1';

// The most text kept for one thing a step read or wrote. Longer texts are
// cut to this, and the record says so.
export const MAX_STORED_CHARS = 16_000;

// The length in characters, counting each Unicode code point once, as the
// SDKs do.
export function countCharacters(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0xdc00 || unit > 0xdfff) n++;
  }
  return n;
}

// The SHA-256 that seals a closed run: its header, every step in order, and
// the ids of the decisions made in it. Everything a step stores is in it
// except when the server received it. Anyone who holds an export of the
// run can compute it again and compare it with the run.closed event.
export function runDigest(
  run: RunHeader,
  steps: StoredStep[],
  decisionIds: string[],
): string {
  const ordered = [...steps].sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
  return sha256(
    canonicalJson({
      method: RUN_DIGEST_METHOD,
      run: {
        id: run.id,
        agent: run.agent,
        name: run.name,
        status: run.status,
        started_at: run.startedAt.toISOString(),
        ended_at: run.endedAt.toISOString(),
      },
      steps: ordered.map((s) => ({
        id: s.id,
        parent_id: s.parentId,
        seq: s.seq,
        kind: s.kind,
        name: s.name,
        status: s.status,
        started_at: s.startedAt.toISOString(),
        ended_at: s.endedAt.toISOString(),
        attrs: s.attrs,
        io: s.io.map((t) => ({ name: t.name, chars: t.chars, sha256: t.sha256 })),
        source: s.source,
        api_key_id: s.apiKeyId,
        // Only when the step sent text to be screened, so a run without any
        // hashes exactly as it did before screening existed.
        ...(s.screening ? { screening: s.screening } : {}),
      })),
      decision_ids: [...decisionIds].sort(),
    }),
  );
}
