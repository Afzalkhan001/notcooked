'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import Stripe from 'stripe'
import { z } from 'zod'
import { authedAction } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'

const petSchema = z.object({
  name: z.string().trim().min(1).max(60),
  species: z.string().trim().min(1).max(40),
})

export const addPet = authedAction(petSchema, async (input, user) => {
  const supabase = await createClient()
  const { error } = await supabase.from('pets').insert({ ...input, owner_id: user.id })
  if (error) throw new Error('Could not add your pet')
  revalidatePath('/dashboard')
})

const bookingSchema = z.object({
  petId: z.string().uuid(),
  clinicId: z.string().uuid(),
  startsAt: z.coerce.date(),
  reason: z.string().trim().min(3).max(300),
})

export const bookAppointment = authedAction(bookingSchema, async (input, user) => {
  const supabase = await createClient()
  const { data: appointment, error } = await supabase
    .from('appointments')
    .insert({
      pet_id: input.petId,
      clinic_id: input.clinicId,
      owner_id: user.id,
      starts_at: input.startsAt.toISOString(),
      reason: input.reason,
    })
    .select('id')
    .single()
  if (error) throw new Error('Could not book that slot')

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!)
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer_email: user.email,
    metadata: { appointmentId: appointment.id },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: 2000,
          product_data: { name: 'Appointment deposit' },
        },
      },
    ],
    success_url: `${process.env.NEXT_PUBLIC_SITE_URL}/dashboard`,
  })
  redirect(session.url!)
})

const cancelSchema = z.object({ appointmentId: z.string().uuid() })

export const cancelAppointment = authedAction(cancelSchema, async ({ appointmentId }) => {
  const supabase = await createClient()
  const { error } = await supabase.rpc('cancel_appointment', { p_appointment: appointmentId })
  if (error) throw new Error('Could not cancel the appointment')
  revalidatePath('/dashboard')
})

const rescheduleSchema = z.object({
  appointmentId: z.string().uuid(),
  startsAt: z.coerce.date(),
  returnTo: z.enum(['/dashboard', '/clinic']),
})

export const rescheduleAppointment = authedAction(rescheduleSchema, async (input) => {
  const supabase = await createClient()
  const { error } = await supabase.rpc('reschedule_appointment', {
    p_appointment: input.appointmentId,
    p_starts_at: input.startsAt.toISOString(),
  })
  if (error) throw new Error('Could not move the appointment')
  revalidatePath(input.returnTo)
  redirect(input.returnTo)
})
