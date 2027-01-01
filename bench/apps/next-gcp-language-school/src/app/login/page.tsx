import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/session';
import { safeReturnPath } from '@/lib/validation';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Sign in' };

type Props = { searchParams: Promise<{ next?: string | string[] }> };

export default async function LoginPage({ searchParams }: Props) {
  const next = safeReturnPath((await searchParams).next);
  if (await currentUser()) redirect(next);

  return (
    <>
      <h1>Welcome to Tidewater</h1>
      <LoginForm next={next} />
    </>
  );
}
