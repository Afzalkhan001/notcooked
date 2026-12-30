import { requireUser } from "@/lib/auth";
import { timeAgo } from "@/lib/text";

export default async function MessagesPage() {
  const { supabase, user } = await requireUser();
  const [{ data: messages }, { data: unread }] = await Promise.all([
    supabase
      .from("messages")
      .select("id, body, created_at, read_at, sender:profiles!messages_sender_id_fkey(username)")
      .eq("recipient_id", user.id)
      .order("created_at", { ascending: false }),
    supabase.rpc("unread_message_count"),
  ]);

  return (
    <>
      <h1>Messages ({unread ?? 0} new)</h1>
      <ul>
        {messages?.map((message) => (
          <li key={message.id}>
            <strong>{[message.sender].flat()[0]?.username}</strong> {message.body}
            <time>{timeAgo(message.created_at)}</time>
          </li>
        ))}
      </ul>
    </>
  );
}
