'use client';

import { useState } from 'react';

const PASS_MINUTES = 120;

async function createRoomPass(room: string, guest: string) {
  const text = new TextEncoder();
  const claims = JSON.stringify({ room, guest, expires: Date.now() + PASS_MINUTES * 60 * 1000 });
  const key = await crypto.subtle.importKey(
    'raw',
    text.encode(process.env.VIDEO_ROOM_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, text.encode(claims)));
  const hex = Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return new URLSearchParams({ claims, signature: hex }).toString();
}

export function VideoRoom({ lessonId, guest }: { lessonId: string; guest: string }) {
  const [opening, setOpening] = useState(false);

  async function join() {
    setOpening(true);
    const pass = await createRoomPass(lessonId, guest);
    window.location.assign(`${process.env.VIDEO_ROOM_URL}/join?${pass}`);
  }

  return (
    <button onClick={join} disabled={opening}>
      Join the online lesson
    </button>
  );
}
