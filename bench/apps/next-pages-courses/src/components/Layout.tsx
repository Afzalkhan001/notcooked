import type { ReactNode } from "react";
import Head from "next/head";
import Link from "next/link";

export default function Layout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <Head>
        <title>{`${title} | LearnWell`}</title>
      </Head>
      <nav>
        <Link href="/">Courses</Link>
        <Link href="/login">Sign in</Link>
        <a href="/api/auth/logout?returnTo=/">Sign out</a>
      </nav>
      <main>
        <h1>{title}</h1>
        {children}
      </main>
    </>
  );
}
