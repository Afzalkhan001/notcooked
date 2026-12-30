import type { ReactNode } from 'react';

export const metadata = {
  title: 'Stride',
  description: 'A running coach in your pocket',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
