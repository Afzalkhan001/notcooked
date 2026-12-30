"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const { error } = await createClient().auth.signInWithOtp({ email });
    setMessage(error ? error.message : "Check your inbox for a sign-in link.");
  }

  return (
    <form onSubmit={submit}>
      <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <button type="submit">Email me a link</button>
      <p>{message}</p>
    </form>
  );
}
