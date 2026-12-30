import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'

const payloadSchema = z.object({
  petId: z.string().uuid(),
  results: z.array(z.object({ test: z.string(), result: z.string() })).min(1),
  reportedAt: z.string().datetime(),
})

export async function POST(request: Request) {
  const parsed = payloadSchema.safeParse(await request.json())
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid payload' }, { status: 422 })
  }

  const { petId, results, reportedAt } = parsed.data
  const { error } = await createAdminClient()
    .from('lab_results')
    .insert(
      results.map((item) => ({
        pet_id: petId,
        test_name: item.test,
        result: item.result,
        reported_at: reportedAt,
      })),
    )
  if (error) {
    return NextResponse.json({ error: 'Could not store results' }, { status: 500 })
  }
  return NextResponse.json({ stored: results.length }, { status: 201 })
}
