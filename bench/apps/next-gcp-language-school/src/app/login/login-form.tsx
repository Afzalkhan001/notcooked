'use client';

import { useState, type FormEvent } from 'react';

type Mode = 'signin' | 'register' | 'forgot' | 'confirm';

const FORMS: Record<Mode, { title: string; button: string; url: string; method: string }> = {
  signin: { title: 'Sign in', button: 'Sign in', url: '/api/auth/session', method: 'POST' },
  register: { title: 'New student', button: 'Create account', url: '/api/auth/register', method: 'POST' },
  forgot: { title: 'Forgot your password?', button: 'Send a code', url: '/api/auth/reset', method: 'POST' },
  confirm: { title: 'Choose a new password', button: 'Save password', url: '/api/auth/reset', method: 'PUT' },
};

export function LoginForm({ next }: { next: string }) {
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const form = FORMS[mode];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');

    const fields = Object.fromEntries(new FormData(event.currentTarget));
    const response = await fetch(form.url, {
      method: form.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
    const answer = await response.json();
    setBusy(false);

    if (!response.ok) {
      setMessage(answer.error);
      return;
    }
    if (mode === 'forgot') {
      const until = new Date(answer.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessage(`We sent a code to ${answer.email}. It works until ${until}.`);
      setMode('confirm');
      return;
    }
    if (mode === 'confirm') {
      setMessage('Your new password is saved. You can sign in now.');
      setMode('signin');
      return;
    }

    window.localStorage.setItem('tidewater.area', answer.role === 'STAFF' ? 'office' : 'school');
    window.location.assign(next);
  }

  return (
    <section className="card">
      <h2>{form.title}</h2>
      {message && <p className="notice">{message}</p>}
      <form className="stack" onSubmit={submit}>
        {mode === 'register' && (
          <label>
            Name
            <input name="name" autoComplete="name" required minLength={2} />
          </label>
        )}
        <label>
          Email
          <input
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </label>
        {mode === 'confirm' && (
          <label>
            Code from the email
            <input name="code" inputMode="numeric" pattern="\d{6}" autoComplete="one-time-code" required />
          </label>
        )}
        {mode !== 'forgot' && (
          <label>
            Password
            <input
              name="password"
              type="password"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              minLength={mode === 'signin' ? 1 : 10}
              required
            />
          </label>
        )}
        <button type="submit" disabled={busy}>
          {form.button}
        </button>
      </form>
      <p>
        {mode !== 'signin' && <button onClick={() => setMode('signin')}>I have an account</button>}{' '}
        {mode !== 'register' && <button onClick={() => setMode('register')}>I am new here</button>}{' '}
        {mode === 'signin' && <button onClick={() => setMode('forgot')}>I forgot my password</button>}
      </p>
    </section>
  );
}
