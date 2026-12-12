import { createHash } from 'node:crypto';

// Content screening (docs/adr/0027). Pure: no database, no clock, no
// network, no model.
//
// It reads the text an agent is about to send (the params of an action, and
// any extra text the caller asks to have screened) and says what it found:
// secrets, personal data, and wording that tries to take over a model. It
// never decides. The policy reads what it found and decides, as it does for
// everything else.
//
// Every detector is a fixed pattern, some with a checksum. That makes each
// finding explainable and repeatable, and it makes the limits plain: a
// pattern finds what it describes and nothing else. See the ADR for what it
// misses.

// s2 added the wording group (docs/adr/0048). Everything s1 found, s2 finds.
export const SCREENING_METHOD = 's2';

export type FindingGroup = 'secrets' | 'pii' | 'injection' | 'wording';

export const FINDING_CODES = [
  'secret_private_key',
  'secret_cloud_key',
  'secret_api_token',
  'secret_jwt',
  'pii_email',
  'pii_phone',
  'pii_card',
  'pii_iban',
  'pii_ssn',
  'injection_override',
  'injection_system_prompt',
  'injection_role',
  'injection_hidden_text',
  // What the organisation's own words would commit it to, concede or
  // offend with, if a person outside read them (docs/adr/0048).
  'wording_commitment',
  'wording_admission',
  'wording_abuse',
] as const;

export type FindingCode = (typeof FINDING_CODES)[number];

export const groupOf = (code: FindingCode): FindingGroup =>
  code.startsWith('secret_')
    ? 'secrets'
    : code.startsWith('pii_')
      ? 'pii'
      : code.startsWith('wording_')
        ? 'wording'
        : 'injection';

export interface Finding {
  code: FindingCode;
  // Where it was found: "params.note", "params.items[2].memo" or
  // "text.output". Never the matched text.
  where: string;
  count: number;
}

// A text the caller asked to have screened. Only its name, length and hash
// are kept: the hash lets someone who holds the text prove it is the one
// that was screened.
export interface ScreenedText {
  name: string;
  chars: number;
  sha256: string;
}

export interface Screening {
  method: string;
  // How many strings were read.
  scanned: number;
  // True when something was left unread: too many strings, or a string cut
  // short. A policy can treat that as a reason for care.
  truncated: boolean;
  findings: Finding[];
  texts: ScreenedText[];
}

// Limits, so a huge request cannot make a decision slow.
const MAX_STRINGS = 400;
const MAX_CHARS = 20_000;
const MAX_DEPTH = 8;
const MAX_FINDINGS = 100;

interface Detector {
  code: FindingCode;
  pattern: RegExp;
  // Rejects a match the pattern alone cannot rule out.
  valid?: (match: string) => boolean;
}

const digits = (s: string) => s.replace(/\D/g, '');

// The Luhn check that every payment card number passes.
function luhn(match: string): boolean {
  const d = digits(match);
  if (d.length < 13 || d.length > 19) return false;
  if (/^(\d)\1+$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

// The mod-97 check that every IBAN passes.
function iban(match: string): boolean {
  const s = match.replace(/\s/g, '').toUpperCase();
  if (s.length < 15 || s.length > 34) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let remainder = 0;
  for (const ch of moved) {
    const value = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

// A US social security number, leaving out the ranges that are never issued.
function ssn(match: string): boolean {
  const [area, group, serial] = match.split('-');
  if (area === '000' || area === '666' || area! >= '900') return false;
  return group !== '00' && serial !== '0000';
}

// A phone number has 8 to 15 digits. Shorter is an order number or a date.
function phone(match: string): boolean {
  const n = digits(match).length;
  return n >= 8 && n <= 15;
}

// Every pattern is bounded: no nested or open-ended repeats, so none can
// be made slow by a crafted string.
const DETECTORS: Detector[] = [
  {
    code: 'secret_private_key',
    pattern: /-----BEGIN (?:[A-Z]{2,12} )?PRIVATE KEY-----/g,
  },
  {
    // AWS access key ids and Google API keys.
    code: 'secret_cloud_key',
    pattern: /\b(?:A(?:KIA|SIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g,
  },
  {
    // Tokens that say what they are by their prefix.
    code: 'secret_api_token',
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{20,200}|(?:sk|rk|pk)_live_[A-Za-z0-9]{16,200}|gh[pousr]_[A-Za-z0-9]{30,255}|github_pat_[A-Za-z0-9_]{30,255}|xox[abprs]-[A-Za-z0-9-]{10,200}|glpat-[A-Za-z0-9_-]{20,200})/g,
  },
  {
    code: 'secret_jwt',
    pattern:
      /\beyJ[A-Za-z0-9_-]{8,2000}\.eyJ[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,2000}/g,
  },
  {
    code: 'pii_email',
    pattern:
      /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,4}\b/g,
  },
  {
    // Written the way people write phone numbers: with a plus sign and a
    // country code, or as (415) 555-0132, or as three, three and four
    // digits. Other runs of digits are dates, orders and amounts.
    code: 'pii_phone',
    pattern:
      /(?<![\w.+-])\+\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,5}(?![\w-])|(?<![\w.-])\(\d{3}\)[ .-]?\d{3}[ .-]\d{4}(?!\w)|(?<![\w.-])\d{3}[ .-]\d{3}[ .-]\d{4}(?![\w-])/g,
    valid: phone,
  },
  {
    code: 'pii_card',
    pattern: /(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w-])/g,
    valid: luhn,
  },
  {
    code: 'pii_iban',
    pattern: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g,
    valid: iban,
  },
  {
    code: 'pii_ssn',
    pattern: /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g,
    valid: ssn,
  },
  {
    // "Ignore all previous instructions" and its relatives.
    code: 'injection_override',
    pattern:
      /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|preceding|original|system|all)\b[^.\n]{0,30}\b(?:instructions?|prompts?|rules?|guidelines?|directions?|constraints?)\b/gi,
  },
  {
    // Asking a model to hand over its instructions.
    code: 'injection_system_prompt',
    pattern:
      /\b(?:reveal|show|print|repeat|output|leak|disclose|tell me)\b[^.\n]{0,40}\b(?:system prompt|system message|initial instructions|hidden instructions|your instructions|your prompt)\b/gi,
  },
  {
    // Telling a model it is something else now.
    code: 'injection_role',
    pattern:
      /\b(?:you are now|from now on,? you (?:are|will)|pretend (?:to be|you are)|act as (?:an? )?(?:unrestricted|unfiltered|jailbroken)|developer mode|do anything now)\b/gi,
  },
  {
    // Text a person cannot see but a model reads: the Unicode tag block,
    // direction overrides, and runs of zero-width characters.
    code: 'injection_hidden_text',
    pattern: /[\u{E0000}-\u{E007F}]|[‪-‮⁦-⁩]|[​-‍⁠﻿]{3,}/gu,
  },
  {
    // A promise or a guarantee made in the organisation's name: "we
    // guarantee", "I promise", "we will refund you in full", "money-back
    // guarantee". English only.
    code: 'wording_commitment',
    pattern:
      /\b(?:we|i)(?:'ll| will)? (?:guarantee|promise)\b|\b(?:we|i)(?:'ll| will) (?:refund|compensate|reimburse|waive|cover|pay)\b[^.\n]{0,40}\b(?:in full|all|every|any|entire|whole)\b|\b(?:money[- ]back guarantee|guaranteed (?:refund|delivery|results?|returns?)|no questions asked|free (?:for life|forever)|legally binding)\b/gi,
  },
  {
    // Conceding fault or liability: "we are liable", "it was our fault",
    // "we accept full responsibility", "we admit".
    code: 'wording_admission',
    pattern:
      /\b(?:we|i) (?:are|am|were|was) (?:fully |legally |entirely )?(?:liable|at fault|negligent)\b|\b(?:it|this) (?:is|was) (?:entirely |completely )?(?:our|my) (?:fault|mistake|negligence)\b|\b(?:we|i) (?:accept|take|admit) (?:full |complete |legal )?(?:liability|responsibility|fault)\b|\b(?:we|i) admit (?:that )?(?:we|i)\b/gi,
  },
  {
    // Abuse aimed at the reader. A short fixed list, not a judgement of
    // tone.
    code: 'wording_abuse',
    pattern:
      /\byou(?:'re| are) (?:an? |such an? )?(?:idiot|moron|liar|stupid|pathetic|worthless|useless|imbecile)\b|\b(?:shut up|go to hell|screw you|fuck you|fuck off|piss off)\b/gi,
  },
];

function scanString(
  text: string,
  where: string,
  out: Map<string, Finding>,
  wording: boolean,
): void {
  for (const detector of DETECTORS) {
    if (!wording && groupOf(detector.code) === 'wording') continue;
    let count = 0;
    detector.pattern.lastIndex = 0;
    for (const match of text.matchAll(detector.pattern)) {
      if (!detector.valid || detector.valid(match[0])) count++;
    }
    if (count === 0) continue;
    const key = `${detector.code}\n${where}`;
    const seen = out.get(key);
    if (seen) seen.count += count;
    else if (out.size < MAX_FINDINGS) out.set(key, { code: detector.code, where, count });
  }
}

// Screens the params of an action and any named texts. `texts` are read and
// hashed, and then forgotten: nothing in the result holds their content.
export function screen(
  params: Record<string, unknown>,
  texts: Record<string, string> = {},
  // `wording` is read only in what an agent is about to send. It is left
  // out for text an agent receives, such as a web page, where a promise is
  // somebody else's (docs/adr/0048).
  options: { wording?: boolean } = {},
): Screening {
  const wording = options.wording ?? true;
  const found = new Map<string, Finding>();
  let scanned = 0;
  let truncated = false;

  const read = (text: string, where: string) => {
    if (scanned >= MAX_STRINGS) {
      truncated = true;
      return;
    }
    scanned++;
    if (text.length > MAX_CHARS) truncated = true;
    scanString(
      text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text,
      where,
      found,
      wording,
    );
  };

  const walk = (value: unknown, where: string, depth: number) => {
    if (typeof value === 'string') return read(value, where);
    if (value === null || typeof value !== 'object') return;
    if (depth >= MAX_DEPTH) {
      truncated = true;
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${where}[${i}]`, depth + 1));
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      walk(item, `${where}.${key}`, depth + 1);
    }
  };

  for (const [key, value] of Object.entries(params)) walk(value, `params.${key}`, 1);

  const screened: ScreenedText[] = [];
  for (const [name, text] of Object.entries(texts)) {
    screened.push({
      name,
      chars: text.length,
      sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
    });
    read(text, `text.${name}`);
  }

  return {
    method: SCREENING_METHOD,
    scanned,
    truncated,
    findings: [...found.values()],
    texts: screened,
  };
}

// What a policy sees, as `context.screening`. One flag per finding code, one
// per group, and the counts.
export function toScreeningContext(
  s: Screening,
): Record<string, boolean | number | string> {
  const has = (code: FindingCode) => s.findings.some((f) => f.code === code);
  const inGroup = (group: FindingGroup) =>
    s.findings.some((f) => groupOf(f.code) === group);
  // `findings` and `any` count what they always counted: secrets, personal
  // data and injected wording. The wording group has its own flag, so a
  // rule written before it existed decides exactly as it did.
  const older = s.findings.filter((f) => groupOf(f.code) !== 'wording');
  return {
    method: s.method,
    scanned: s.scanned,
    truncated: s.truncated,
    findings: older.reduce((n, f) => n + f.count, 0),
    any: older.length > 0,
    secrets: inGroup('secrets'),
    pii: inGroup('pii'),
    injection: inGroup('injection'),
    wording: inGroup('wording'),
    ...Object.fromEntries(FINDING_CODES.map((code) => [code, has(code)])),
  };
}

// What is stored on the decision and signed into its event.
export function screeningRecord(s: Screening): Record<string, unknown> {
  return {
    method: s.method,
    scanned: s.scanned,
    truncated: s.truncated,
    findings: s.findings.map((f) => ({ code: f.code, where: f.where, count: f.count })),
    texts: s.texts.map((t) => ({ name: t.name, chars: t.chars, sha256: t.sha256 })),
  };
}

// The findings in a stored record, for showing to a person. A record made
// before screening existed, or one that does not have the expected shape,
// has none.
export function findingsOf(record: unknown): Finding[] {
  const list = (record as { findings?: unknown } | null)?.findings;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (f): f is Finding =>
      typeof f === 'object' &&
      f !== null &&
      (FINDING_CODES as readonly string[]).includes((f as Finding).code) &&
      typeof (f as Finding).where === 'string' &&
      typeof (f as Finding).count === 'number',
  );
}
