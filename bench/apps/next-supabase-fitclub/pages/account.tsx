import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { callApi, supabase } from '../lib/supabaseBrowser';

interface Profile {
  id: string;
  full_name: string;
  phone: string | null;
  role: string;
  plan: string;
  loyalty_points: number;
}

interface Member { id: string; full_name: string; email: string; plan: string; loyalty_points: number }

export default function Account() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [plan, setPlan] = useState('');
  const [members, setMembers] = useState<Member[]>([]);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) return;

    const { data } = await supabase
      .from('profiles')
      .select('id, full_name, phone, role, plan, loyalty_points')
      .eq('id', auth.user.id)
      .single();
    setProfile(data);

    const bucket = supabase.storage.from('progress-photos');
    const { data: files } = await bucket.list(auth.user.id);
    if (files?.length) {
      // Temporary links, they stop working after ten minutes
      const { data: links } = await bucket.createSignedUrls(files.map((file) => `${auth.user.id}/${file.name}`), 600);
      setPhotos(links?.map((link) => link.signedUrl) ?? []);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email'));
    const { error } = await supabase.auth.signInWithOtp({ email });
    setNotice(error ? error.message : 'Check your email for the sign-in link.');
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const { error } = await supabase
      .from('profiles')
      .update({ full_name: String(form.get('full_name')), phone: String(form.get('phone')) })
      .eq('id', profile!.id);
    setNotice(error ? error.message : 'Saved.');
  }

  async function upload(bucket: string, event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const { error } = await supabase.storage.from(bucket).upload(`${profile!.id}/${Date.now()}-${file.name}`, file);
    setNotice(error ? error.message : 'Uploaded.');
    await load();
  }

  async function redeem() {
    const { error } = await supabase.rpc('redeem_free_pass');
    setNotice(error ? error.message : 'Your free day pass is ready at the front desk.');
    await load();
  }

  async function writePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const result = await callApi<{ plan: string }>('/api/coach/plan', {
        goal: form.get('goal'),
        days: Number(form.get('days')),
      });
      setPlan(result.plan);
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  async function loadMembers() {
    try {
      setMembers((await callApi<{ members: Member[] }>('/api/staff')).members);
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  async function givePoints(memberId: string) {
    try {
      await callApi('/api/staff', { memberIds: [memberId], points: 50 });
      await loadMembers();
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  if (!profile) {
    return (
      <form onSubmit={signIn}>
        <h1>Sign in</h1>
        <input name="email" type="email" placeholder="Email" required />
        <button>Email me a link</button>
        {notice && <p role="status">{notice}</p>}
      </form>
    );
  }

  return (
    <main>
      <h1>Hi {profile.full_name || 'there'}</h1>
      {notice && <p role="status">{notice}</p>}
      <p>Plan: {profile.plan}. Points: {profile.loyalty_points}.</p>
      <button onClick={redeem} disabled={profile.loyalty_points < 500}>Swap 500 points for a day pass</button>

      <form onSubmit={saveProfile}>
        <input name="full_name" defaultValue={profile.full_name} />
        <input name="phone" defaultValue={profile.phone ?? ''} />
        <button>Save</button>
      </form>

      <h2>Progress photos</h2>
      {photos.map((url) => <img key={url} src={url} alt="My progress" width={160} />)}
      <input type="file" accept="image/*" onChange={(event) => upload('progress-photos', event)} />

      <h2>Medical form</h2>
      <input type="file" accept="application/pdf" onChange={(event) => upload('medical-forms', event)} />

      <h2>My week plan</h2>
      <form onSubmit={writePlan}>
        <input name="goal" placeholder="My goal" required />
        <input name="days" type="number" min={1} max={6} defaultValue={3} />
        <button>Write my plan</button>
      </form>
      {plan && <pre>{plan}</pre>}

      {profile.role === 'staff' && (
        <section>
          <h2>Members</h2>
          <button onClick={loadMembers}>Show members</button>
          {members.map((member) => (
            <p key={member.id}>
              {member.full_name} ({member.email}), {member.plan}, {member.loyalty_points} points
              <button onClick={() => givePoints(member.id)}>Give 50 points</button>
            </p>
          ))}
        </section>
      )}
    </main>
  );
}
