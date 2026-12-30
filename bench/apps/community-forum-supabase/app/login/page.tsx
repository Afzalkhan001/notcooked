"use client";

import { useState, type FormEvent } from "react";
import { createClient } from "@/lib/supabase/client";

export default function LoginPage() {
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email"));
    const { error } = await createClient().auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    setMessage(error ? error.message : "Check your inbox for a sign-in link.");
  }

  return (
    <form onSubmit={submit}>
      <h1>Sign in</h1>
      <input name="email" type="email" placeholder="you@example.com" required />
      <button type="submit">Email me a link</button>
      {message && <p>{message}</p>}
    </form>
  );
}
