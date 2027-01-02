import Link from 'next/link';
import { requireUser } from '@/lib/auth';
import { isPlan, plans, setPlan, stripe } from '@/lib/billing';

type Props = { searchParams: Promise<{ session_id?: string }> };

export default async function BillingSuccess({ searchParams }: Props) {
  const user = await requireUser();
  const { session_id: sessionId } = await searchParams;
  if (!sessionId?.startsWith('cs_')) return <p>We could not find that checkout.</p>;

  const checkout = await stripe.checkout.sessions.retrieve(sessionId);
  const plan = checkout.metadata?.plan;
  if (checkout.metadata?.user_id !== user.id || !isPlan(plan)) return <p>We could not find that checkout.</p>;

  const subscription = checkout.subscription;
  await setPlan(user.id, plan, typeof subscription === 'string' ? subscription : (subscription?.id ?? null));

  return (
    <main>
      <h1>You are on the {plans[plan].label}</h1>
      <p>Your {plans[plan].monthlyCredits} monthly credits are on their way.</p>
      <Link href="/dashboard">Write your first brief</Link>
    </main>
  );
}
