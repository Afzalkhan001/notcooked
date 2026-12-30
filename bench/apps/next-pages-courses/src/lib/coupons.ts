type Coupon = { percentOff?: number; amountOff?: number; endsAt: string };

const COUPONS: Record<string, Coupon> = {
  WELCOME20: { percentOff: 20, endsAt: "2027-12-31" },
  TENBUCKS: { amountOff: 1000, endsAt: "2027-06-30" },
};

export function findCoupon(code: string | undefined) {
  if (!code) return null;
  return COUPONS[code.trim().toUpperCase()] ?? null;
}

export function applyCoupon(priceCents: number, coupon: Coupon | null) {
  if (!coupon || new Date(coupon.endsAt) < new Date()) {
    return priceCents;
  }
  let result = priceCents;
  if (coupon.percentOff) {
    result = Math.round(result * (1 - coupon.percentOff / 100));
  }
  if (coupon.amountOff) {
    result = result - coupon.amountOff;
  }
  return Math.max(result, 0);
}
