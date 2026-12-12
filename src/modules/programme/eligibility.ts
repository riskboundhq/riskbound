import type { ProgrammeCheck } from '../../db/schema';

// Who may join the cover programme (docs/adr/0052). Fixed rules, read
// from the organisation's own record. Nobody at Riskbound looks.

export const MIN_HISTORY_DAYS = 30;
export const MIN_DECISIONS_30D = 100;

export interface EligibilityFacts {
  // A live certificate (ADR 0049), and whether it still holds.
  certificate: 'certified' | 'lapsed' | null;
  // When the first decision was made, or null with none.
  firstDecisionAt: Date | null;
  decisions30d: number;
}

export function eligibility(
  facts: EligibilityFacts,
  now: Date,
): { eligible: boolean; checks: ProgrammeCheck[] } {
  const days = facts.firstDecisionAt
    ? Math.floor((now.getTime() - facts.firstDecisionAt.getTime()) / 86_400_000)
    : 0;
  const checks: ProgrammeCheck[] = [
    {
      key: 'certified',
      ok: facts.certificate === 'certified',
      detail:
        facts.certificate === 'certified'
          ? 'Holds a certificate that is in force.'
          : facts.certificate === 'lapsed'
            ? 'The certificate has lapsed. Meet the standard again.'
            : 'Holds no certificate. Get certified first.',
    },
    {
      key: 'history',
      ok: days >= MIN_HISTORY_DAYS,
      detail: facts.firstDecisionAt
        ? `Actions have been checked for ${days} day${days === 1 ? '' : 's'}. ${MIN_HISTORY_DAYS} are needed.`
        : `No action has been checked yet. ${MIN_HISTORY_DAYS} days of them are needed.`,
    },
    {
      key: 'in_use',
      ok: facts.decisions30d >= MIN_DECISIONS_30D,
      detail: `${facts.decisions30d} actions were checked in the last 30 days. ${MIN_DECISIONS_30D} are needed.`,
    },
  ];
  return { eligible: checks.every((c) => c.ok), checks };
}

// The year of an enrolment that a moment falls in: years run from the day
// the terms were accepted.
export function yearOf(acceptedAt: Date, at: Date): { start: Date; end: Date } {
  const start = new Date(acceptedAt);
  while (true) {
    const next = new Date(start);
    next.setUTCFullYear(next.getUTCFullYear() + 1);
    if (next.getTime() > at.getTime()) return { start, end: next };
    start.setTime(next.getTime());
  }
}
