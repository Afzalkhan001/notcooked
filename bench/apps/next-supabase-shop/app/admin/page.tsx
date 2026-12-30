import { AdminPanel } from '@/components/AdminPanel';
import { admin } from '@/lib/supabase/admin';

export default async function AdminPage() {
  const { data: orders } = await admin.from('orders').select('*');
  return (
    <>
      <AdminPanel />
      <pre>{JSON.stringify(orders, null, 2)}</pre>
    </>
  );
}
