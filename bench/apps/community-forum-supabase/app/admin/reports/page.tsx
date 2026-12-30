import { createAdminClient } from "@/lib/supabase/admin";
import { timeAgo } from "@/lib/text";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const supabase = createAdminClient();
  const { data: reports } = await supabase
    .from("reports")
    .select("id, reason, created_at, reporter:profiles(username), post:posts(body, thread_id)")
    .is("resolved_at", null)
    .order("created_at", { ascending: false });

  return (
    <>
      <h1>Open reports</h1>
      <ul>
        {reports?.map((report) => (
          <li key={report.id}>
            <p>{report.reason}</p>
            <blockquote>{[report.post].flat()[0]?.body}</blockquote>
            Reported by {[report.reporter].flat()[0]?.username} {timeAgo(report.created_at)}
          </li>
        ))}
      </ul>
    </>
  );
}
