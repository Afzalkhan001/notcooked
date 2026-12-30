import 'server-only'
import type { User } from '@supabase/supabase-js'
import { redirect } from 'next/navigation'
import type { z } from 'zod'
import { createClient } from '@/lib/supabase/server'

export async function requireUser(): Promise<User> {
  const supabase = await createClient()
  const { data } = await supabase.auth.getUser()
  if (!data.user) redirect('/login')
  return data.user
}

export async function requireClinicStaff() {
  const user = await requireUser()
  const supabase = await createClient()
  const { data: membership } = await supabase
    .from('clinic_staff')
    .select('clinic_id')
    .eq('user_id', user.id)
    .limit(1)
    .maybeSingle()
  if (!membership) redirect('/dashboard')
  return { user, clinicId: membership.clinic_id as string }
}

/** Wraps a form action: signs the caller in first, then validates the form fields. */
export function authedAction<Schema extends z.ZodTypeAny>(
  schema: Schema,
  run: (input: z.infer<Schema>, user: User) => Promise<void>,
) {
  return async (formData: FormData) => {
    const user = await requireUser()
    await run(schema.parse(Object.fromEntries(formData)), user)
  }
}
