import { serviceClient } from '../_shared/clients.ts';

type InboundEmail = {
  from: { email: string };
  subject: string;
  text: string;
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const message = (await req.json()) as InboundEmail;
  const supabase = serviceClient();

  const { data: contacts } = await supabase
    .from('contacts')
    .select('id, org_id')
    .eq('email', message.from.email.toLowerCase());

  if (contacts?.length) {
    await supabase.from('notes').insert(
      contacts.map((contact) => ({
        org_id: contact.org_id,
        contact_id: contact.id,
        body: `Email received: ${message.subject}\n\n${message.text}`,
      })),
    );
  }

  return Response.json({ matched: contacts?.length ?? 0 });
});
