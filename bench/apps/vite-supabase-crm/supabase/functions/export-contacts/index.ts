import { serviceClient } from '../_shared/clients.ts';
import { corsHeaders } from '../_shared/cors.ts';

function toCsvCell(value: string | null) {
  return `"${(value ?? '').replaceAll('"', '""')}"`;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const orgId = new URL(req.url).searchParams.get('org_id');
  if (!orgId) return new Response('Missing org_id', { status: 400, headers: corsHeaders });

  const { data: contacts, error } = await serviceClient()
    .from('contacts')
    .select('name, email, company, created_at')
    .eq('org_id', orgId)
    .order('name');
  if (error) return new Response('Export failed', { status: 500, headers: corsHeaders });

  const lines = contacts.map((contact) =>
    [contact.name, contact.email, contact.company, contact.created_at].map(toCsvCell).join(','),
  );

  return new Response(['name,email,company,added', ...lines].join('\n'), {
    headers: {
      ...corsHeaders,
      'Content-Type': 'text/csv',
      'Content-Disposition': 'attachment; filename="contacts.csv"',
    },
  });
});
