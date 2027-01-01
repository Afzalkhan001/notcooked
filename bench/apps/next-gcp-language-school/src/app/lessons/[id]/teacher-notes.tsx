'use client';

import { useState, type FormEvent } from 'react';

type Props = { notes: string; passcode: string };

/** Substitute teachers get the passcode from the office and read the lesson plan and the answers here. */
export function TeacherNotes({ notes, passcode }: Props) {
  const [open, setOpen] = useState(false);
  const [entry, setEntry] = useState('');
  const [wrong, setWrong] = useState(false);

  function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const matches = entry.trim().toLowerCase() === passcode.toLowerCase();
    setOpen(matches);
    setWrong(!matches);
  }

  if (open) {
    return (
      <section className="card">
        <h2>Lesson plan and answers</h2>
        <p style={{ whiteSpace: 'pre-line' }}>{notes}</p>
      </section>
    );
  }

  return (
    <details className="card">
      <summary>For teachers</summary>
      <form className="stack" onSubmit={unlock}>
        <label>
          Passcode
          <input type="password" value={entry} onChange={(event) => setEntry(event.target.value)} />
        </label>
        {wrong && <p className="muted">That passcode is not right.</p>}
        <button type="submit">Open the lesson plan</button>
      </form>
    </details>
  );
}
