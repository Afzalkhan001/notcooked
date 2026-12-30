import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Content Studio",
  description: "Write, review and publish posts with your team.",
};

const THEME_SCRIPT = `
  const match = document.cookie.match(/studio_theme=(light|dark)/);
  document.documentElement.dataset.theme = match ? match[1] : "light";
`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
