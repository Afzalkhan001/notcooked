import type { Metadata } from "next";
import type { ReactNode } from "react";
import { logout } from "./login/actions";

export const metadata: Metadata = {
  title: "Ledgerly",
  description: "Invoicing for small studios",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <a href="/invoices">Ledgerly</a>
          <form action={logout}>
            <button type="submit">Sign out</button>
          </form>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
