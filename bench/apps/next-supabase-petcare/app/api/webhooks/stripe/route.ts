import { NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createAdminClient } from '@/lib/supabase/admin'

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!)

function readEvent(payload: string, signature: string | null) {
  if (!signature) return null
  try {
    return stripe.webhooks.constructEvent(payload, signature, process.env.STRIPE_WEBHOOK_SECRET!)
  } catch {
    return null
  }
}

export async function POST(request: Request) {
  const event = readEvent(await request.text(), request.headers.get('stripe-signature'))
  if (!event) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  }

  if (event.type === 'checkout.session.completed') {
    const appointmentId = event.data.object.metadata?.appointmentId
    if (appointmentId) {
      const { error } = await createAdminClient()
        .from('appointments')
        .update({ deposit_paid: true })
        .eq('id', appointmentId)
      if (error) {
        return NextResponse.json({ error: 'Update failed' }, { status: 500 })
      }
    }
  }
  return NextResponse.json({ received: true })
}
