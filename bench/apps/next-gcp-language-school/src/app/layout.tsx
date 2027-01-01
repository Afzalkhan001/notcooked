import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Tidewater Language School', template: '%s | Tidewater' },
  description: 'Small group lessons in Portuguese, Spanish, French and Italian, online and in Porto.',
};

const HOME_LINKS = new Map([
  ['STUDENT', { href: '/account', label: 'My lessons' }],
  ['TEACHER', { href: '/teach', label: 'My classes' }],
  ['STAFF', { href: '/admin', label: 'Office' }],
]);

export default async function RootLayout({ children }: { children: ReactNode }) {
  const role = (await cookies()).get('tw_role')?.value ?? '';
  const home = HOME_LINKS.get(role) ?? { href: '/login', label: 'Sign in' };

  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <Link href="/" className="brand">
            Tidewater
          </Link>
          <nav>
            <Link href="/">Lessons</Link>
            <Link href={home.href}>{home.label}</Link>
          </nav>
        </header>
        <main>{children}</main>
        <footer className="site-footer">Tidewater Language School, Rua das Flores 118, Porto</footer>
      </body>
    </html>
  );
}
