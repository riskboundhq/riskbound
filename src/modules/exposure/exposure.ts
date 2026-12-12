// What a decision exposes (docs/adr/0047): who or what an action reaches
// outside the organisation if it runs. A policy reads it as
// `context.exposure`, so a rule can say "anything a customer will read
// waits for a person" without naming every tool.
//
// It describes and never decides, like screening and the behaviour model.

// The four kinds, fixed:
//   customer  a customer will read or receive it (a reply, an email, a text)
//   public    anyone can see it (a post, a published page, a review reply)
//   money     it moves or commits money (a refund, a payment, a discount)
//   data      it sends data outside the organisation (an export, a share)
export const EXPOSURE_KINDS = ['customer', 'public', 'money', 'data'] as const;
export type ExposureKind = (typeof EXPOSURE_KINDS)[number];

export interface Exposure {
  kinds: ExposureKind[];
  // Where the kinds came from. `set`: an admin set them for this tool.
  // `stated`: the caller said so. `guessed`: read from the tool's name by
  // the word lists below. `none`: nothing was said and nothing was
  // recognised, which is not the same as "exposes nothing".
  source: 'set' | 'stated' | 'guessed' | 'none';
}

// Words in a tool's name that suggest a kind. Whole words only, after the
// name is split at every separator and capital letter. Fixed lists, so the
// same name always reads the same way. Words with an everyday second
// meaning (order, call, text, price) are left out: a wrong guess is worse
// than none, because a guess looks like knowledge.
const WORDS: Record<ExposureKind, readonly string[]> = {
  customer: [
    'email',
    'mail',
    'sms',
    'message',
    'reply',
    'respond',
    'notify',
    'chat',
    'whatsapp',
    'dm',
  ],
  public: [
    'post',
    'publish',
    'tweet',
    'announce',
    'broadcast',
    'review',
    'comment',
    'blog',
    'social',
    'press',
  ],
  money: [
    'refund',
    'pay',
    'payment',
    'payout',
    'charge',
    'transfer',
    'invoice',
    'credit',
    'discount',
    'coupon',
    'purchase',
    'wire',
    'withdraw',
  ],
  data: ['export', 'share', 'upload', 'forward', 'webhook', 'dump'],
};

const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

// What an action exposes. What an admin set for the tool wins over
// everything: it is how a wrong guess, or a caller that says too little, is
// corrected. Then what the caller states: it knows its own tool. An empty
// list from either is saying "nothing", and that is kept.
export function exposureOf(
  tool: string,
  stated?: readonly ExposureKind[],
  set?: readonly string[] | null,
): Exposure {
  if (set) {
    return { kinds: EXPOSURE_KINDS.filter((k) => set.includes(k)), source: 'set' };
  }
  if (stated) {
    return {
      kinds: EXPOSURE_KINDS.filter((k) => stated.includes(k)),
      source: 'stated',
    };
  }
  const words = wordsOf(tool);
  const kinds = EXPOSURE_KINDS.filter((kind) =>
    words.some((w) => WORDS[kind].includes(w)),
  );
  return { kinds, source: kinds.length > 0 ? 'guessed' : 'none' };
}

// What a policy sees, as `context.exposure`: one flag for each kind, `any`,
// `outward` for the two a person outside reads, and where it came from.
export function toExposureContext(e: Exposure): Record<string, boolean | string> {
  const has = (k: ExposureKind) => e.kinds.includes(k);
  return {
    source: e.source,
    known: e.source !== 'none',
    any: e.kinds.length > 0,
    outward: has('customer') || has('public'),
    ...Object.fromEntries(EXPOSURE_KINDS.map((k) => [k, has(k)])),
  };
}

// What is stored on the decision and signed into its event.
export function exposureRecord(e: Exposure): { kinds: ExposureKind[]; source: string } {
  return { kinds: e.kinds, source: e.source };
}

// The kinds on a stored decision. Empty for one made before this existed.
export function exposureKindsOf(stored: unknown): ExposureKind[] {
  const kinds = (stored as { kinds?: unknown } | null)?.kinds;
  if (!Array.isArray(kinds)) return [];
  return EXPOSURE_KINDS.filter((k) => kinds.includes(k));
}
