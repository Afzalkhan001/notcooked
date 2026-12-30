import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Campfire",
  description: "A friendly place to ask and answer",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const supabase = await createClient();
  const { data: announcements } = await supabase
    .from("announcements")
    .select("id, title, body")
    .order("created_at", { ascending: false })
    .limit(2);

  return (
    <html lang="en">
      <body>
        <nav>
          <Link href="/">Campfire</Link>
          <Link href="/new">New thread</Link>
          <Link href="/messages">Messages</Link>
          <Link href="/login">Sign in</Link>
        </nav>
        {announcements?.map((item) => (
          <aside key={item.id}>
            <strong>{item.title}</strong> {item.body}
          </aside>
        ))}
        <main>{children}</main>
      </body>
    </html>
  );
}
