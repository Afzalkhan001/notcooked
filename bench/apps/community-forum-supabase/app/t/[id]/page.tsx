import { notFound } from "next/navigation";
import { PostBody } from "@/components/PostBody";
import { createClient } from "@/lib/supabase/server";
import { timeAgo } from "@/lib/text";
import { deleteThread, reply, reportPost, toggleSolved } from "./actions";

type Props = { params: Promise<{ id: string }> };

export default async function ThreadPage({ params }: Props) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: thread } = await supabase
    .from("threads")
    .select("id, title, body, solved, locked, author_id")
    .eq("id", id)
    .maybeSingle();
  if (!thread) notFound();

  const [{ data: posts }, { data: auth }] = await Promise.all([
    supabase.from("posts").select("id, body, created_at").eq("thread_id", id).order("created_at"),
    supabase.auth.getUser(),
  ]);
  const isAuthor = auth.user !== null && auth.user.id === thread.author_id;

  return (
    <article>
      <h1>{thread.title}</h1>
      <PostBody source={thread.body} />
      {isAuthor && (
        <>
          <form action={toggleSolved.bind(null, thread.id)}>
            <button type="submit">{thread.solved ? "Mark as open" : "Mark as solved"}</button>
          </form>
          <form action={deleteThread.bind(null, thread.id)}>
            <button type="submit">Delete thread</button>
          </form>
        </>
      )}
      {posts?.map((post) => (
        <section key={post.id}>
          <PostBody source={post.body} />
          <time>{timeAgo(post.created_at)}</time>
          <form action={reportPost.bind(null, post.id)}>
            <input name="reason" placeholder="What is wrong?" required />
            <button type="submit">Report</button>
          </form>
        </section>
      ))}
      {!thread.locked && (
        <form action={reply.bind(null, thread.id)}>
          <textarea name="body" required />
          <button type="submit">Reply</button>
        </form>
      )}
    </article>
  );
}
