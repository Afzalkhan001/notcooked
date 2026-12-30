import { NextResponse, type NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'

export async function GET(request: NextRequest) {
  const search = request.nextUrl.searchParams.get('q')?.trim() ?? ''
  if (search.length < 2) {
    return NextResponse.json({ owners: [] })
  }

  const { data, error } = await createAdminClient()
    .from('profiles')
    .select('id, full_name, phone, pets(id, name, species, notes)')
    .ilike('full_name', `%${search}%`)
    .limit(20)
  if (error) {
    return NextResponse.json({ error: 'Search failed' }, { status: 500 })
  }
  return NextResponse.json({ owners: data })
}
