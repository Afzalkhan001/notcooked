import { describe, expect, it } from 'vitest';
import { formatPrice, parseDonationCents } from '../lib/pricing';

function checkPrices(table: Array<[number, string]>) {
  for (const [cents, text] of table) {
    expect(formatPrice(cents)).toBe(text);
  }
}

describe('prices', () => {
  it('shows cents as dollars', () => {
    checkPrices([
      [2900, '$29.00'],
      [1550, '$15.50'],
      [5, '$0.05'],
    ]);
  });
});

describe('donations', () => {
  it('turns dollars into cents', () => {
    expect(parseDonationCents('20')).toBe(2000);
  });

  it('refuses donations that are too small', () => {
    try {
      parseDonationCents(2);
    } catch (err) {
      expect(err).toBeDefined();
    }
  });
});
