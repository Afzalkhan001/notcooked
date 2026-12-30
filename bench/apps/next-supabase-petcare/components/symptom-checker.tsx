'use client'

import { useState } from 'react'

export function SymptomChecker() {
  const [answer, setAnswer] = useState('')
  const [pending, setPending] = useState(false)

  async function ask(formData: FormData) {
    setPending(true)
    try {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.NEXT_PUBLIC_OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            {
              role: 'system',
              content: 'You help pet owners decide how urgently to see a vet. Never diagnose.',
            },
            { role: 'user', content: String(formData.get('symptoms')) },
          ],
        }),
      })
      const data = await response.json()
      setAnswer(data.choices?.[0]?.message?.content ?? 'No answer, please call your clinic.')
    } finally {
      setPending(false)
    }
  }

  return (
    <form action={ask}>
      <h2>Is it urgent?</h2>
      <textarea name="symptoms" placeholder="Describe what you are seeing" required />
      <button type="submit" disabled={pending}>
        {pending ? 'Checking...' : 'Check'}
      </button>
      {answer && <p>{answer}</p>}
    </form>
  )
}
