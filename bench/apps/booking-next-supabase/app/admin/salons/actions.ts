'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function setPublished(formData: FormData) {
  await requireAdmin();
  await createAdminClient()
    .from('salons')
    .update({ published: formData.get('published') === 'true' })
    .eq('id', String(formData.get('salonId')));
  revalidatePath('/admin/salons');
}
