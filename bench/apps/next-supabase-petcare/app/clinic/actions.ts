'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'

const statusSchema = z.object({
  appointmentId: z.string().uuid(),
  status: z.enum(['requested', 'confirmed', 'completed']),
})

export async function updateAppointmentStatus(formData: FormData) {
  const { appointmentId, status } = statusSchema.parse(Object.fromEntries(formData))

  const { error } = await createAdminClient()
    .from('appointments')
    .update({ status })
    .eq('id', appointmentId)
  if (error) throw new Error('Could not update the appointment')

  revalidatePath('/clinic')
}
