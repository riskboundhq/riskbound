// Base rates for the factor price model (ADR 0014).
//
// PLACEHOLDERS. These numbers are not from any insurer and not from loss
// data. Riskbound holds no claims or loss history. They exist so the model
// can be built, tested and shown. An insurer that prices cover replaces
// this table with its own, and the pack says which table was used.

export interface BaseRate {
  // Expected yearly loss as a share of the money moved, in basis points
  // (1 bp is 0.01%).
  lossRateBps: number;
  // Expected yearly loss per 1,000 actions, in minor units. For actions
  // that move no money but can still do harm, such as sending a message.
  perThousandActionsMinor: number;
}

export interface BaseRateTable {
  // Who set these rates. "placeholder" until an insurer supplies real ones.
  source: string;
  placeholder: boolean;
  version: string;
  // Tried in order. The first pattern that matches the tool name sets the
  // action type. A tenant names its own tools, so this is a guess, and the
  // pack shows the guess for every tool.
  types: { type: string; match: RegExp; rate: BaseRate }[];
  // For tools no pattern matches.
  fallback: { type: string; rate: BaseRate };
}

export const PLACEHOLDER_BASE_RATES: BaseRateTable = {
  source: 'placeholder',
  placeholder: true,
  version: 'placeholder-2026-12',
  types: [
    {
      type: 'refund',
      match: /refund|chargeback|credit/i,
      rate: { lossRateBps: 50, perThousandActionsMinor: 0 },
    },
    {
      type: 'payment',
      match: /pay|transfer|payout|wire|withdraw|charge|invoice/i,
      rate: { lossRateBps: 100, perThousandActionsMinor: 0 },
    },
    {
      type: 'data_change',
      match: /delete|drop|update|write|modify|remove|cancel/i,
      rate: { lossRateBps: 0, perThousandActionsMinor: 5_000 },
    },
    {
      type: 'messaging',
      match: /email|mail|message|sms|send|notify|post/i,
      rate: { lossRateBps: 0, perThousandActionsMinor: 2_000 },
    },
  ],
  fallback: { type: 'other', rate: { lossRateBps: 25, perThousandActionsMinor: 1_000 } },
};

export function actionTypeOf(
  table: BaseRateTable,
  tool: string,
): { type: string; rate: BaseRate } {
  const hit = table.types.find((t) => t.match.test(tool));
  return hit ? { type: hit.type, rate: hit.rate } : table.fallback;
}

// The table as plain data, for the pack and the API.
export function describeBaseRates(table: BaseRateTable) {
  return {
    source: table.source,
    placeholder: table.placeholder,
    version: table.version,
    types: [
      ...table.types.map((t) => ({
        type: t.type,
        match: t.match.source,
        lossRateBps: t.rate.lossRateBps,
        perThousandActionsMinor: t.rate.perThousandActionsMinor,
      })),
      {
        type: table.fallback.type,
        match: null,
        lossRateBps: table.fallback.rate.lossRateBps,
        perThousandActionsMinor: table.fallback.rate.perThousandActionsMinor,
      },
    ],
  };
}
