import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useOrg } from '@/hooks/useOrg';
import { adminClient } from '@/lib/adminClient';
import { supabase } from '@/lib/supabase';

type Member = { user_id: string; email: string; role: string };

export default function Team() {
  const org = useOrg();
  const [email, setEmail] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [message, setMessage] = useState('');

  const { data: members = [], refetch } = useQuery({
    queryKey: ['members', org?.id],
    enabled: !!org,
    queryFn: async () => {
      const { data, error } = await supabase.from('org_members').select('user_id, email, role').eq('org_id', org!.id);
      if (error) throw error;
      return data as Member[];
    },
  });

  async function invite(event: FormEvent) {
    event.preventDefault();
    const { data, error } = await adminClient.auth.admin.inviteUserByEmail(email);
    if (error) {
      setMessage(error.message);
      return;
    }
    await adminClient.from('org_members').insert({ org_id: org!.id, user_id: data.user.id, email, role: 'member' });
    setMessage(`Invited ${email}`);
    setEmail('');
    refetch();
  }

  async function createWorkspace(event: FormEvent) {
    event.preventDefault();
    const { error } = await supabase.rpc('create_org', { p_name: workspace });
    if (error) setMessage(error.message);
    else window.location.reload();
  }

  if (!org) {
    return (
      <form onSubmit={createWorkspace}>
        <h1>Create your workspace</h1>
        <input value={workspace} onChange={(event) => setWorkspace(event.target.value)} required />
        <button type="submit">Create</button>
        {message && <p>{message}</p>}
      </form>
    );
  }

  return (
    <>
      <h1>{org.name}</h1>
      <p>Plan: {org.plan}</p>
      <ul>
        {members.map((member) => (
          <li key={member.user_id}>
            {member.email} · {member.role}
          </li>
        ))}
      </ul>
      <form onSubmit={invite}>
        <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
        <button type="submit">Invite</button>
      </form>
      {message && <p>{message}</p>}
    </>
  );
}
