import { SuspendMemberButton } from "@/components/SuspendMemberButton";
import { requireModerator } from "@/lib/auth";
import { setThreadLocked } from "./actions";

export default async function ModerationPage() {
  const { supabase } = await requireModerator();
  const [{ data: threads }, { data: members }] = await Promise.all([
    supabase.from("threads").select("id, title, locked").order("created_at", { ascending: false }).limit(50),
    supabase.from("profiles").select("id, username").order("created_at", { ascending: false }).limit(50),
  ]);

  return (
    <>
      <h1>Moderation</h1>
      <h2>Threads</h2>
      <ul>
        {threads?.map((thread) => (
          <li key={thread.id}>
            {thread.title}
            <form action={setThreadLocked.bind(null, thread.id, !thread.locked)}>
              <button type="submit">{thread.locked ? "Unlock" : "Lock"}</button>
            </form>
          </li>
        ))}
      </ul>
      <h2>Newest members</h2>
      <ul>
        {members?.map((member) => (
          <li key={member.id}>
            {member.username} <SuspendMemberButton userId={member.id} />
          </li>
        ))}
      </ul>
    </>
  );
}
