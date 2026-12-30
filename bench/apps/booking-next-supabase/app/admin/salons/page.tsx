import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { setPublished } from './actions';

export default async function AdminSalonsPage() {
  await requireAdmin();
  const { data: salons } = await createAdminClient()
    .from('salons')
    .select('id, name, city, published')
    .order('created_at', { ascending: false });

  return (
    <>
      <h1>Salons</h1>
      <table>
        <tbody>
          {salons?.map((salon) => (
            <tr key={salon.id}>
              <td>{salon.name}</td>
              <td>{salon.city}</td>
              <td>
                <form action={setPublished}>
                  <input type="hidden" name="salonId" value={salon.id} />
                  <input type="hidden" name="published" value={String(!salon.published)} />
                  <button type="submit">{salon.published ? 'Hide' : 'Publish'}</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
