// Consent: a person decides whether an app may read their findings.
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SignIn } from '@/components/sign-in';
import { currentUser } from '@/lib/auth';
import { backTo, checkAuthorize, OAuthFailure } from '@/lib/oauth';

export const metadata: Metadata = { title: 'Connect an app' };

const FIELDS = ['client_id', 'redirect_uri', 'response_type', 'state', 'code_challenge', 'code_challenge_method', 'resource', 'scope'] as const;

export default async function Authorize({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const params: Record<string, string> = {};
  for (const f of FIELDS) if (typeof raw[f] === 'string') params[f] = raw[f];
  let checked: Awaited<ReturnType<typeof checkAuthorize>>;
  try {
    checked = await checkAuthorize(params);
  } catch (err) {
    if (!(err instanceof OAuthFailure)) throw err;
    return (
      <div className="stack narrow">
        <h1>This app cannot connect</h1>
        <p>{err.message}</p>
      </div>
    );
  }
  const { request, error } = checked;
  if (error) redirect(backTo(request, { error: error.code, error_description: error.message }));
  const user = await currentUser();
  if (!user) {
    return (
      <div className="stack narrow">
        <h1>Sign in to connect {request.client_name}</h1>
        <SignIn next={`/oauth/authorize?${new URLSearchParams(params)}`} />
      </div>
    );
  }
  return (
    <div className="stack narrow">
      <h1>Let {request.client_name} read your NotCooked projects?</h1>
      <div className="panel pad stack-tight">
        <p>
          It will be able to see, as <b>{user.login}</b>:
        </p>
        <ul className="plain">
          <li>your projects, scores and findings</li>
          <li>who is changing which files</li>
          <li>conventions and decisions your team uploaded</li>
        </ul>
        <p>It cannot change anything. You can disconnect it at any time.</p>
      </div>
      <p className="note">
        The app chose its own name. You will be sent to <b>{new URL(request.redirect_uri).host}</b>. Only allow this if you just started connecting it.
      </p>
      <form action="/oauth/decision" method="post" className="row">
        {Object.entries(params).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <button className="btn" name="decision" value="allow">
          Allow
        </button>
        <button className="btn quiet" name="decision" value="deny">
          Cancel
        </button>
      </form>
    </div>
  );
}
