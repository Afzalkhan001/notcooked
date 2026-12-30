const DAY_MS = 86_400_000;

type LineAmount = { quantity: number; unitPriceCents: number; taxable: boolean };

export function formatMoney(cents: number, currency = "USD") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

export function parseAmount(input: string) {
  const cleaned = input.replace(/[^0-9.-]/g, "");
  const value = Number.parseFloat(cleaned);
  if (Number.isNaN(value)) {
    throw new Error(`Not a valid amount: ${input}`);
  }
  return Math.round(value * 100);
}

export function invoiceTotals(items: LineAmount[], taxRateBps: number) {
  let subtotal = 0;
  let taxable = 0;
  for (const item of items) {
    const amount = Math.round(item.quantity * item.unitPriceCents);
    subtotal += amount;
    if (item.taxable) {
      taxable += amount;
    }
  }
  const tax = Math.round((taxable * taxRateBps) / 10_000);
  return { subtotal, tax, total: subtotal + tax };
}

/** 1.5% per started week overdue, capped at 10% of the balance. */
export function lateFeeCents(balanceCents: number, dueDate: Date, now = new Date()) {
  const days = Math.floor((now.getTime() - dueDate.getTime()) / DAY_MS);
  if (days <= 0) return 0;
  const weeks = Math.ceil(days / 7);
  return Math.min(Math.round(balanceCents * 0.015 * weeks), Math.round(balanceCents * 0.1));
}

/** 0.5% per full week paid ahead of the due date, capped at 2% of the balance. */
export function earlyDiscountCents(balanceCents: number, dueDate: Date, now = new Date()) {
  const days = Math.floor((dueDate.getTime() - now.getTime()) / DAY_MS);
  if (days <= 0) return 0;
  const weeks = Math.floor(days / 7);
  return Math.min(Math.round(balanceCents * 0.005 * weeks), Math.round(balanceCents * 0.02));
}
