import { createClient } from 'npm:@supabase/supabase-js@2'

const MAIL_ENDPOINT = 'https://api.mailer.example.com/v1/send'

type DueAppointment = {
  id: string
  owner_id: string
  starts_at: string
  pets: { name: string }
  clinics: { name: string }
}

// Called every hour by the project's scheduler.
Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET')
  if (!secret || req.headers.get('x-cron-secret') !== secret) {
    return new Response('Unauthorized', { status: 401 })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const now = new Date()
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000)
  const { data: due, error } = await supabase
    .from('appointments')
    .select('id, owner_id, starts_at, pets(name), clinics(name)')
    .eq('status', 'confirmed')
    .is('reminded_at', null)
    .gte('starts_at', now.toISOString())
    .lte('starts_at', tomorrow.toISOString())
    .returns<DueAppointment[]>()
  if (error) {
    return Response.json({ error: error.message }, { status: 500 })
  }

  let sent = 0
  for (const appointment of due) {
    const { data } = await supabase.auth.admin.getUserById(appointment.owner_id)
    if (!data.user?.email) continue

    const response = await fetch(MAIL_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${Deno.env.get('MAILER_TOKEN')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        to: data.user.email,
        subject: `${appointment.pets.name} has an appointment tomorrow`,
        text: `See you at ${appointment.clinics.name} at ${appointment.starts_at}.`,
      }),
    })
    if (!response.ok) continue

    await supabase
      .from('appointments')
      .update({ reminded_at: now.toISOString() })
      .eq('id', appointment.id)
    sent += 1
  }

  return Response.json({ sent })
})
