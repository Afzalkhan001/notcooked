import { formatDateTime } from '@/lib/format';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export default async function AdminCustomersPage() {
  const { data: customers } = await createAdminClient()
    .from('profiles')
    .select('id, full_name, phone, no_shows, created_at')
    .order('created_at', { ascending: false })
    .limit(200);

  return (
    <>
      <h1>Customers</h1>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Phone</th>
            <th>No-shows</th>
            <th>Joined</th>
          </tr>
        </thead>
        <tbody>
          {customers?.map((customer) => (
            <tr key={customer.id}>
              <td>{customer.full_name}</td>
              <td>{customer.phone}</td>
              <td>{customer.no_shows}</td>
              <td>{formatDateTime(customer.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
