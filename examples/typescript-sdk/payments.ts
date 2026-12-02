// A stand-in for a real payments API, so the example needs no account.
// It keeps refunds in memory and prints each one.

export interface Refund {
  id: string;
  orderId: string;
  amountMinor: number;
  currency: string;
}

const refunds: Refund[] = [];

export const payments = {
  async refund(orderId: string, amountMinor: number, currency: string): Promise<Refund> {
    const refund = {
      id: `re_${String(refunds.length + 1).padStart(4, '0')}`,
      orderId,
      amountMinor,
      currency,
    };
    refunds.push(refund);
    console.log(`  [payments] refunded ${money(amountMinor, currency)} on ${orderId}`);
    return refund;
  },

  issued(): readonly Refund[] {
    return refunds;
  },
};

export const money = (amountMinor: number, currency = 'USD') =>
  `${(amountMinor / 100).toFixed(2)} ${currency}`;
