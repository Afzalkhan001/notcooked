'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { createBrowserClient } from '@supabase/ssr';

const QUESTIONS = ['How often do you run now?', 'What would you love to do?', 'What gets in the way?'];

export default function WelcomePage() {
  const router = useRouter();
  const [answers, setAnswers] = useState<string[]>(QUESTIONS.map(() => ''));
  const [goal, setGoal] = useState('');
  const [message, setMessage] = useState('');

  async function askQuiz(event: FormEvent) {
    event.preventDefault();
    const res = await fetch('/api/quiz', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers }),
    });
    const body = await res.json();
    setGoal(res.ok ? body.goal : body.error);
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const wantsAccount = form.get('new') === 'on';
    const login = { email: String(form.get('email')), password: String(form.get('password')) };
    const { auth } = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    );
    const { data, error } = wantsAccount
      ? await auth.signUp(login)
      : await auth.signInWithPassword(login);
    if (error) return setMessage(error.message);
    if (!data.session) return setMessage('Check your inbox to confirm your address.');
    router.push('/dashboard');
  }

  return (
    <main>
      <h1>Find your next goal</h1>
      <form onSubmit={askQuiz}>
        {QUESTIONS.map((question, i) => (
          <label key={question}>
            {question}
            <input
              value={answers[i]}
              maxLength={200}
              required
              onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))}
            />
          </label>
        ))}
        <button>Suggest a goal</button>
      </form>
      {goal && <p>{goal}</p>}

      <h2>Sign in</h2>
      <form onSubmit={signIn}>
        <input name="email" type="email" placeholder="you@example.com" required />
        <input name="password" type="password" minLength={10} required />
        <label>
          <input name="new" type="checkbox" /> I am new here
        </label>
        <button>Continue</button>
      </form>
      {message && <p role="status">{message}</p>}
    </main>
  );
}
