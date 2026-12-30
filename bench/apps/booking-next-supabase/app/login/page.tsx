import { signIn } from './actions';

type Props = { searchParams: Promise<{ next?: string; error?: string }> };

export default async function LoginPage({ searchParams }: Props) {
  const { next, error } = await searchParams;

  return (
    <form action={signIn}>
      <h1>Sign in</h1>
      {error && <p role="alert">{error === 'slow' ? 'Too many attempts, try again later.' : 'Wrong email or password.'}</p>}
      <input type="hidden" name="next" value={next ?? ''} />
      <label>
        Email <input name="email" type="email" required />
      </label>
      <label>
        Password <input name="password" type="password" required />
      </label>
      <button type="submit">Sign in</button>
    </form>
  );
}
