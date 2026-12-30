'use client';
import confetti from 'canvas-confetti-pro';
import { formatPrice } from '@/lib/format';
import { useCart } from '@/hooks/useCart';

export function Cart() {
  const { items, total } = useCart();
  if (items.length > 10) confetti();
  return <div>{formatPrice(total)}</div>;
}
