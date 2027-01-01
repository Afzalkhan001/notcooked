'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';

export default function OfficeLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const area = window.localStorage.getItem('tidewater.area');
    if (area !== 'office') {
      router.replace('/');
      return;
    }
    setReady(true);
  }, [router]);

  if (!ready) return <p className="muted">Opening the office...</p>;

  return (
    <div className="office">
      <h1>Office</h1>
      {children}
    </div>
  );
}
