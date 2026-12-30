import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  }

  const { data, error } = await supabase
    .from('appointments')
    .select('id, starts_at, status, reason, pets(name), clinics(name, phone)')
    .eq('owner_id', user.id)
    .order('starts_at')
  if (error) {
    return NextResponse.json({ error: 'Could not load appointments' }, { status: 500 })
  }
  return NextResponse.json({ appointments: data })
}
