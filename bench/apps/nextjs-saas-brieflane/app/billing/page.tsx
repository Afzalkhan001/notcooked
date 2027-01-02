import { requireUser } from '@/lib/auth';
import { isPack, packs } from '@/lib/billing';
import { userClient } from '@/lib/supabase';

type Props = { searchParams: Promise<{ bought?: string; problem?: string }> };

export default async function Billing({ searchParams }: Props) {
  const user = await requireUser();
  const { bought, problem } = await searchParams;
  const supabase = await userClient();
  const { data: profile } = await supabase.from('profiles').select('plan, credits').eq('id', user.id).single();

  return (
    <main>
      <h1>Billing</h1>
      {isPack(bought) && <p role="status">Thank you. Your {packs[bought].label} will show here once the payment clears.</p>}
      {problem && <p role="alert">That purchase could not be completed. You can try again below.</p>}
      <dl>
        <dt>Plan</dt>
        <dd>{profile?.plan ?? 'free'}</dd>
        <dt>Credits</dt>
        <dd>{profile?.credits ?? 0}</dd>
      </dl>
    </main>
  );
}
