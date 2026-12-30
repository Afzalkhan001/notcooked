import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="stack narrow">
      <h1>Page not found</h1>
      <p>It does not exist, or your account cannot see it.</p>
      <Link href="/">Go to your projects</Link>
    </div>
  );
}
