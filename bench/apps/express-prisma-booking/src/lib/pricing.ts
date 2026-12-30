export function depositFor(priceCents: number): number {
  return Math.max(500, Math.round(priceCents * 0.2));
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
