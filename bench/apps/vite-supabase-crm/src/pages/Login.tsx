import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const result = await supabase.auth.signInWithPassword({ email, password });
    if (result.error) {
      setError('Wrong email or password');
      return;
    }
    navigate(location.state?.from ?? '/contacts', { replace: true });
  }

  return (
    <form onSubmit={handleSubmit}>
      <h1>Sign in</h1>
      {error && <p role="alert">{error}</p>}
      <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email" />
      <input
        type="password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        placeholder="Password"
      />
      <button type="submit">Sign in</button>
    </form>
  );
}
