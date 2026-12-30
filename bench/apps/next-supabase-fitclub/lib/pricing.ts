export function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

// Donations to the youth programme: any whole number of dollars from 5 to 1000.
export function parseDonationCents(dollars: unknown): number {
  const amount = Number(dollars);
  if (!Number.isInteger(amount) || amount < 5 || amount > 1000) {
    throw new Error('Please choose a donation between $5 and $1000');
  }
  return amount * 100;
}
