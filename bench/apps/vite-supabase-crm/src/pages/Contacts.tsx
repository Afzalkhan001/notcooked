import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ImportContacts } from '@/components/ImportContacts';
import { useOrg } from '@/hooks/useOrg';
import { formatDate } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { Contact } from '@/types';

export default function Contacts() {
  const org = useOrg();
  const [search, setSearch] = useState('');

  const { data: contacts = [] } = useQuery({
    queryKey: ['contacts', search],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('contacts')
        .select('*')
        .ilike('name', `%${search}%`)
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      return data as Contact[];
    },
  });

  return (
    <>
      <h1>Contacts</h1>
      <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search" />
      {org && (
        <a href={`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/export-contacts?org_id=${org.id}`}>Export CSV</a>
      )}
      <ul>
        {contacts.map((contact) => (
          <li key={contact.id}>
            <Link to={`/contacts/${contact.id}`}>{contact.name}</Link> {contact.company} · added{' '}
            {formatDate(contact.created_at)}
          </li>
        ))}
      </ul>
      {org && <ImportContacts orgId={org.id} />}
    </>
  );
}
