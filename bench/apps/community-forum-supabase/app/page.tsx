import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { excerpt, timeAgo } from "@/lib/text";

export default async function HomePage() {
  const supabase = await createClient();
  const [{ data: categories }, { data: counts }, { data: threads }] = await Promise.all([
    supabase.from("categories").select("id, name, description").order("position"),
    supabase.rpc("category_counts"),
    supabase
      .from("threads")
      .select("id, title, body, solved, created_at")
      .order("created_at", { ascending: false })
      .limit(30),
  ]);

  const countFor = (id: number) =>
    counts?.find((row: { category_id: number; thread_count: number }) => row.category_id === id)?.thread_count ?? 0;

  return (
    <>
      <ul>
        {categories?.map((category) => (
          <li key={category.id}>
            <strong>{category.name}</strong> ({countFor(category.id)}) {category.description}
          </li>
        ))}
      </ul>
      {threads?.map((thread) => (
        <article key={thread.id}>
          <h2>
            <Link href={`/t/${thread.id}`}>{thread.title}</Link> {thread.solved && "(solved)"}
          </h2>
          <p>{excerpt(thread.body)}</p>
          <time>{timeAgo(thread.created_at)}</time>
        </article>
      ))}
    </>
  );
}
