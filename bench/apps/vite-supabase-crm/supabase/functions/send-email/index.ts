import { userClient } from '../_shared/clients.ts';
import { corsHeaders } from '../_shared/cors.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const supabase = userClient(req);
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
  const { data: auth } = await supabase.auth.getUser(token);
  if (!auth.user) {
    return Response.json({ error: 'Please sign in' }, { status: 401, headers: corsHeaders });
  }

  const { contactId, subject, text } = await req.json();
  const { data: contact } = await supabase.from('contacts').select('email').eq('id', contactId).maybeSingle();
  if (!contact?.email) {
    return Response.json({ error: 'Contact not found' }, { status: 404, headers: corsHeaders });
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'Pipeline <outreach@pipeline.example>',
      reply_to: auth.user.email,
      to: contact.email,
      subject,
      text,
    }),
  });

  return Response.json({ sent: response.ok }, { status: response.ok ? 200 : 502, headers: corsHeaders });
});
