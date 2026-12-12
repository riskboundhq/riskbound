// Amounts are kept in minor units: cents for most currencies. How many
// minor units make one unit depends on the currency (ISO 4217): the yen
// has none, the Kuwaiti dinar has a thousand. A code not listed here is
// taken to have two decimals, which is right for most.

const NO_DECIMALS = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);
const THREE_DECIMALS = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

export function minorDigits(currency: string): number {
  const code = currency.toUpperCase();
  if (NO_DECIMALS.has(code)) return 0;
  if (THREE_DECIMALS.has(code)) return 3;
  return 2;
}

// An amount in whole units, such as 12.5 for 1250 minor units of USD.
export function majorUnits(minor: number, currency: string): number {
  return minor / 10 ** minorDigits(currency);
}

// An amount to read, such as "12.50 USD" or "1250 JPY".
export function moneyText(minor: number, currency: string): string {
  return `${majorUnits(minor, currency).toFixed(minorDigits(currency))} ${currency}`;
}
