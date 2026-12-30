import Link from "next/link";

export default function HomePage() {
  return (
    <section>
      <h1>Keep your team on track</h1>
      <p>Create a team, invite your people and see what is due this week.</p>
      <Link href="/dashboard">Open your dashboard</Link>
    </section>
  );
}
