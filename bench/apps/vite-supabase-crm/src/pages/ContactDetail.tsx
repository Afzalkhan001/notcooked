import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { draftFollowUp } from '../lib/ai';
import { formatDate, formatRelativeTime } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Contact, Note } from '../types';

type Template = { id: string; org_id: string | null; name: string; body: string };

export default function ContactDetail() {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState('');

  const { data } = useQuery({
    queryKey: ['contact', id],
    queryFn: async () => {
      const [contact, notes, templates, tags] = await Promise.all([
        supabase.from('contacts').select('*').eq('id', id).single(),
        supabase.from('notes').select('*').eq('contact_id', id).order('created_at', { ascending: false }),
        supabase.from('email_templates').select('id, org_id, name, body').order('name'),
        supabase.from('contact_tags').select('tags(id, name)').eq('contact_id', id),
      ]);
      return {
        contact: contact.data as Contact,
        notes: (notes.data ?? []) as Note[],
        templates: (templates.data ?? []) as Template[],
        tags: (tags.data ?? []).flatMap((row) => row.tags),
      };
    },
  });

  if (!data) return <p>Loading…</p>;
  const { contact, notes, templates, tags } = data;

  async function addNote(event: FormEvent) {
    event.preventDefault();
    await supabase.from('notes').insert({ org_id: contact.org_id, contact_id: contact.id, body: note });
    setNote('');
    queryClient.invalidateQueries({ queryKey: ['contact', id] });
  }

  async function sendDraft() {
    const { error } = await supabase.functions.invoke('send-email', {
      body: { contactId: contact.id, subject: 'Following up', text: draft },
    });
    setStatus(error ? 'The email was not sent.' : 'Sent!');
  }

  return (
    <>
      <h1>{contact.name}</h1>
      <p>
        {contact.email} · added {formatDate(contact.created_at)}
      </p>
      <p>{tags.map((tag) => `#${tag.name}`).join(' ')}</p>

      <h2>Notes</h2>
      <form onSubmit={addNote}>
        <textarea value={note} onChange={(event) => setNote(event.target.value)} required />
        <button type="submit">Add note</button>
      </form>
      {notes.map((item) => (
        <p key={item.id}>
          {item.body} <small>{formatRelativeTime(item.created_at)}</small>
        </p>
      ))}

      <h2>Email</h2>
      {templates.map((template) => (
        <button key={template.id} onClick={() => setDraft(template.body.replace('{{name}}', contact.name))}>
          {template.name} {template.org_id ? '' : '(built-in)'}
        </button>
      ))}
      <button onClick={async () => setDraft(await draftFollowUp(contact, notes))}>Write it for me</button>
      <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
      <button onClick={sendDraft} disabled={!draft || !contact.email}>
        Send
      </button>
      {status && <p>{status}</p>}
    </>
  );
}
