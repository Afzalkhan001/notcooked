import type { Metadata } from 'next';
import Link from 'next/link';
import { acceptInvite } from '@/app/actions';
import { SignIn } from '@/components/sign-in';
import { currentUser, hash } from '@/lib/auth';
import { asSystem } from '@/lib/db';

export const metadata: Metadata = { title: 'Invite', robots: { index: false } };

export default async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const user = await currentUser();
  // Holding the link is what allows seeing the project's name.
  const [invite] = await asSystem((q) => q<{ name: string; login: string }>('select p.name, u.login from notcooked.invites i join notcooked.projects p on p.id = i.project_id join notcooked.users u on u.id = i.created_by where i.token_hash = $1 and i.expires_at > now()', [hash(token)]));
  if (!invite) {
    return (
      <div className="stack narrow">
        <h1>This invite no longer works</h1>
        <p>It has expired or was cancelled. Ask for a new link.</p>
        <Link href="/">Go to NotCooked</Link>
      </div>
    );
  }
  return (
    <div className="stack narrow">
      <h1>Join {invite.name}</h1>
      <p>{invite.login} invited you. Members see this project’s findings and who is changing which files.</p>
      {user ? (
        <form action={acceptInvite}>
          <input type="hidden" name="invite" value={token} />
          <button className="btn">Join as {user.login}</button>
        </form>
      ) : (
        <SignIn next={`/invite/${encodeURIComponent(token)}`} />
      )}
    </div>
  );
}
