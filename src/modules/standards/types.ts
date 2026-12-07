// The shape of a standards catalog. See docs/adr/0013.
//
// A catalog maps the items of one outside framework to the Riskbound
// controls that address them. It is data in code, versioned with the code,
// so a change to a mapping is reviewed like any other change.

// How much of a framework item Riskbound covers, on its own, for the agent
// actions that go through it.
//   full:    the item asks for something Riskbound does, and nothing more is
//            needed for the actions Riskbound sees. Rare on purpose.
//   partial: Riskbound does part of it, or gives the evidence for it, and
//            the customer still has work to do. Most items are this.
//   none:    Riskbound does not address it. Listed so the gap is visible.
export type Coverage = 'full' | 'partial' | 'none';

// The Riskbound controls a catalog may point to. Each has an entry in
// CONTROLS (controls.ts) with what it does and how its evidence is read.
export const CONTROL_IDS = [
  'agent-registry',
  'agent-inventory',
  'policy-check',
  'policy-versioning',
  'human-approval',
  'rate-limit',
  'spend-cap',
  'kill-switch',
  'fail-closed',
  'decision-log',
  'signed-evidence',
  'evidence-sealing',
  'result-reporting',
  'watch-score',
  'content-screening',
  'run-traces',
  'failure-groups',
  'gateway',
] as const;

export type ControlId = (typeof CONTROL_IDS)[number];

export interface FrameworkItem {
  // Stable id inside this catalog. Used in URLs and in packs.
  id: string;
  // The framework's own number for the item, exactly as the framework
  // writes it. Null when we are not sure of the number: then the title
  // describes the item instead, and nothing is guessed.
  ref: string | null;
  title: string;
  // A heading the framework groups items under, such as "GOVERN".
  group: string;
  coverage: Coverage;
  // Empty when coverage is none.
  controls: ControlId[];
  // Why this coverage, in a sentence or two.
  why: string;
  // What the customer still has to do or show. Required unless coverage is
  // full.
  gaps: string | null;
  // What we are not sure of, if anything: a number, a reading of the text,
  // or whether a control is enough. Shown next to the item.
  unsure: string | null;
}

export interface Framework {
  // Used in URLs: /v1/standards/:id.
  id: string;
  name: string;
  publisher: string;
  // The edition of the framework this catalog maps.
  edition: string;
  // Where to read the framework itself.
  source: string;
  // The version of this mapping. Bump it on any change to the items.
  catalogVersion: string;
  // What the mapping covers and what it does not, in a few sentences.
  scope: string;
  items: FrameworkItem[];
}
