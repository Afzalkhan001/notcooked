import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import '@fontsource-variable/archivo/wdth.css';
import './globals.css';
import { currentUser } from '@/lib/auth';
import { signOut } from './actions';

// Pages carry a per-request script nonce and depend on who is signed in, so none are prerendered.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'NotCooked', template: '%s · NotCooked' },
  description: 'Finds the security and quality mistakes AI-written code keeps making.',
};

export default async function Layout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  return (
    <html lang="en">
      <body>
        <header className="top">
          <div className="wrap">
            <Link href={user ? '/projects' : '/'} className="brand">
              <svg width="22" height="20" viewBox="0 0 22 17" aria-hidden="true">
                <path d="M0 0h22c0 7-4 11-9 12v5H9v-5C4 11 0 7 0 0Z" fill="var(--accent)" />
              </svg>
              NotCooked
            </Link>
            {user && (
              <nav aria-label="Main">
                <Link href="/projects">Projects</Link>
                <Link href="/account">Connections</Link>
                <form action={signOut}>
                  <button className="link">Sign out</button>
                </form>
              </nav>
            )}
          </div>
        </header>
        <main className="wrap">{children}</main>
      </body>
    </html>
  );
}
