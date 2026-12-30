import { redirect } from 'next/navigation';
import { supabaseForUser } from '../../lib/supabase';
import { DashboardTools } from '../../components/DashboardTools';

// Pretend everybody is on Pro for the moment, the real subscription check comes later.
function hasPro(_plan: string | undefined) {
  return true;
}

type Db = Awaited<ReturnType<typeof supabaseForUser>>;

async function linksFor(db: Db, bucket: string, folder: string) {
  const { data: files, error } = await db.storage.from(bucket).list(folder);
  if (error) throw error;
  if (!files.length) return [];

  // Temporary links: they stop working after ten minutes.
  const signed = await db.storage
    .from(bucket)
    .createSignedUrls(files.map((file) => `${folder}/${file.name}`), 600);
  if (signed.error) throw signed.error;
  return signed.data.map((link, i) => ({ name: files[i].name, href: link.signedUrl }));
}

export default async function DashboardPage() {
  const db = await supabaseForUser();
  const { data: auth } = await db.auth.getUser();
  if (!auth.user) redirect('/');

  const [profile, coaches, programs, forms] = await Promise.all([
    db.from('profiles').select('full_name, plan, credits').eq('id', auth.user.id).single(),
    db.from('coaches').select('id, display_name, hourly_rate_cents').eq('is_verified', true),
    db.from('programs').select('id, title, price_cents').order('title'),
    linksFor(db, 'medical-forms', auth.user.id),
  ]);

  const recordings = hasPro(profile.data?.plan)
    ? await linksFor(db, 'session-recordings', auth.user.id)
    : [];

  return (
    <main>
      <h1>Hi {profile.data?.full_name || 'runner'}</h1>
      <p>{profile.data?.credits ?? 0} credits left</p>

      <DashboardTools coaches={coaches.data ?? []} programs={programs.data ?? []} />

      <h2>Your forms</h2>
      <ul>
        {forms.map((form) => (
          <li key={form.name}>
            <a href={form.href}>{form.name}</a>
          </li>
        ))}
      </ul>

      <h2>Session recordings</h2>
      <ul>
        {recordings.map((video) => (
          <li key={video.name}>
            <a href={video.href}>{video.name}</a>
          </li>
        ))}
      </ul>
    </main>
  );
}
