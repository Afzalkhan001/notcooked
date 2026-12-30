import { createClient } from 'npm:@supabase/supabase-js@2';

interface Reminder {
  id: string;
  profiles: { email: string; full_name: string };
  classes: { title: string; starts_at: string };
}

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const sendReminder = async (booking: Reminder) => {
  const time = new Date(booking.classes.starts_at).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/New_York',
  });
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'FitClub <hello@fitclub.example.com>',
      to: booking.profiles.email,
      subject: `Tomorrow: ${booking.classes.title}`,
      text: `Hi ${booking.profiles.full_name}, see you tomorrow at ${time} for ${booking.classes.title}.`,
    }),
  });
  if (!response.ok) {
    throw new Error(`Reminder for booking ${booking.id} failed with ${response.status}`);
  }
};

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('Authorization') !== `Bearer ${secret}`) {
    return new Response('Unauthorized', { status: 401 });
  }

  const from = new Date();
  from.setUTCDate(from.getUTCDate() + 1);
  from.setUTCHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setUTCDate(to.getUTCDate() + 1);

  const { data, error } = await supabase
    .from('bookings')
    .select('id, profiles(email, full_name), classes!inner(title, starts_at)')
    .gte('classes.starts_at', from.toISOString())
    .lt('classes.starts_at', to.toISOString())
    .returns<Reminder[]>();

  if (error) {
    console.error(error);
    return new Response('Could not load bookings', { status: 500 });
  }

  data.forEach(sendReminder);

  return Response.json({ reminders: data.length });
});
