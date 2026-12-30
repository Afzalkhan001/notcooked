'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'

export default function LoginPage() {
  const [message, setMessage] = useState('')

  async function sendLink(formData: FormData) {
    const supabase = createClient()
    const { error } = await supabase.auth.signInWithOtp({
      email: String(formData.get('email')),
      options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=/dashboard` },
    })
    setMessage(error ? error.message : 'Check your inbox for a sign-in link.')
  }

  return (
    <main>
      <h1>Sign in to Pawbook</h1>
      <form action={sendLink}>
        <input type="email" name="email" placeholder="you@example.com" required />
        <button type="submit">Email me a link</button>
      </form>
      {message && <p role="status">{message}</p>}
    </main>
  )
}
