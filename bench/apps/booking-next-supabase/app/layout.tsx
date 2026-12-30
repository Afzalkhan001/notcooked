import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'Chairtime',
  description: 'Book your next salon appointment',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <nav>
            <Link href="/">Salons</Link> <Link href="/find">Find my booking</Link>{' '}
            <Link href="/account">My account</Link> <Link href="/dashboard">For salons</Link>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
