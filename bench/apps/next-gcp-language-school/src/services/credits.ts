import { unstable_cache } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireEnv } from '@/lib/env';
import { formatDay } from '@/lib/format';

const PAYLANE_URL = 'https://api.paylane.example/v1/checkouts';

export const CREDIT_PACKS = [
  { id: 'starter', name: 'Starter', credits: 5, amountCents: 6500 },
  { id: 'regular', name: 'Regular', credits: 12, amountCents: 14400 },
  { id: 'season', name: 'Season', credits: 30, amountCents: 33000 },
];

export async function getBalance(userId: string) {
  const { credits } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { credits: true } });
  return credits;
}

/** Creates the order and returns the address of the payment page. */
export async function startPurchase(userId: string, packId: string) {
  const pack = CREDIT_PACKS.find((item) => item.id === packId);
  if (!pack) return null;

  const purchase = await prisma.purchase.create({
    data: { userId, packId: pack.id, credits: pack.credits, amountCents: pack.amountCents },
  });

  const appUrl = requireEnv('APP_URL');
  const response = await fetch(PAYLANE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${requireEnv('PAYLANE_SECRET_KEY')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      reference: purchase.id,
      amount: pack.amountCents,
      currency: 'EUR',
      description: `${pack.credits} lesson credits`,
      successUrl: `${appUrl}/account?message=purchase-started`,
      cancelUrl: `${appUrl}/account`,
    }),
  });
  if (!response.ok) {
    throw new Error(`Paylane answered ${response.status} for purchase ${purchase.id}`);
  }
  const checkout = (await response.json()) as { url: string };
  return checkout.url;
}

export async function completePurchase(purchaseId: string, providerRef: string, paidCents: number) {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.purchase.updateMany({
      where: { id: purchaseId, amountCents: paidCents, status: 'PENDING' },
      data: { status: 'PAID', providerRef },
    });
    if (claimed.count === 0) return false;

    const purchase = await tx.purchase.findUniqueOrThrow({ where: { id: purchaseId } });
    await tx.user.update({
      where: { id: purchase.userId },
      data: { credits: { increment: purchase.credits } },
    });
    return true;
  });
}

export const purchaseHistory = unstable_cache(
  async (userId: string) => {
    const purchases = await prisma.purchase.findMany({
      where: { userId, status: 'PAID' },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return purchases.map(({ id, credits, amountCents, createdAt }) => ({
      id,
      credits,
      amountCents,
      day: formatDay(createdAt),
    }));
  },
  ['purchase-history'],
  { revalidate: 120 },
);

/** Returns the number of credits that were added, or null when the code is no longer good. */
export async function redeemGift(userId: string, code: string) {
  const gift = await prisma.giftCode.findUnique({ where: { code: code.trim().toUpperCase() } });
  if (!gift || gift.usesLeft < 1 || gift.expiresAt < new Date()) return null;

  await prisma.$transaction([
    prisma.giftCode.update({ where: { id: gift.id }, data: { usesLeft: gift.usesLeft - 1 } }),
    prisma.user.update({ where: { id: userId }, data: { credits: { increment: gift.credits } } }),
  ]);
  return gift.credits;
}
