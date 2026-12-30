import { requireUser } from '@/lib/auth';
import { redeemReward, updateProfile } from './actions';

export default async function AccountPage() {
  const { user } = await requireUser();
  return (
    <main>
      <form action={updateProfile.bind(null, user.id)}>
        <input name="name" />
        <button>Save</button>
      </form>
      <form action={redeemReward.bind(null, 'welcome')}>
        <button>Redeem welcome reward</button>
      </form>
    </main>
  );
}
