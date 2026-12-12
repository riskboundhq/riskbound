import { majorUnits, minorDigits, moneyText } from '../src/common/money';

// Amounts are stored in minor units, and how many make one unit depends
// on the currency.
describe('money', () => {
  it('knows the currencies that do not have two decimals', () => {
    expect(minorDigits('USD')).toBe(2);
    expect(minorDigits('eur')).toBe(2);
    expect(minorDigits('JPY')).toBe(0);
    expect(minorDigits('KWD')).toBe(3);
    // A code it does not know is taken to have two.
    expect(minorDigits('USDC')).toBe(2);
  });

  it('writes an amount with the right number of decimals', () => {
    expect(moneyText(1250, 'USD')).toBe('12.50 USD');
    expect(moneyText(1250, 'JPY')).toBe('1250 JPY');
    expect(moneyText(1250, 'KWD')).toBe('1.250 KWD');
    expect(majorUnits(1250, 'JPY')).toBe(1250);
  });
});
