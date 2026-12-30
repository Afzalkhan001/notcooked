export function applyPercentOff(amountCents: number, percentOff: number) {
  return Math.round(amountCents * (1 - percentOff / 100));
}

/** Added on top of the ticket price: 3.5% plus a fixed 99 cents, never above $25. */
export function buyerFeeCents(subtotalCents: number) {
  if (subtotalCents === 0) return 0;
  const percentage = Math.round(subtotalCents * 0.035);
  return Math.min(percentage + 99, 2500);
}

/** Withheld from the organizer's payout: 2% of sales, at least 50 cents. */
export function organizerFeeCents(subtotalCents: number) {
  if (subtotalCents === 0) return 0;
  const percentage = Math.round(subtotalCents * 0.02);
  return Math.max(percentage, 50);
}

export function formatPriceRange(pricesCents: number[]) {
  if (pricesCents.length === 0) return "Free";
  const low = Math.min(...pricesCents) / 100;
  const high = Math.max(...pricesCents) / 100;
  return low === high ? `$${low.toFixed(2)}` : `$${low.toFixed(2)} - $${high.toFixed(2)}`;
}
