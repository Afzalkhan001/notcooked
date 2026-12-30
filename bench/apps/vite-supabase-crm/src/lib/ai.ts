import type { Contact, Note } from '../types';

export async function draftFollowUp(contact: Contact, notes: Note[]) {
  const history = notes.map((note) => `- ${note.body}`).join('\n');

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${import.meta.env.VITE_OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'Write a short, friendly follow-up email.' },
        { role: 'user', content: `Contact: ${contact.name} at ${contact.company ?? 'unknown'}\nNotes:\n${history}` },
      ],
    }),
  });

  if (!response.ok) throw new Error('Could not write a draft right now');
  const result = await response.json();
  return result.choices[0].message.content as string;
}
