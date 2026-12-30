import { NextResponse } from "next/server";
import { Resend } from "resend";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const resend = new Resend(process.env.RESEND_API_KEY);
  const supabase = createAdminClient();
  const { data: queued } = await supabase
    .from("digest_queue")
    .select("id, email, subject, body")
    .is("sent_at", null)
    .limit(100);

  let sent = 0;
  for (const digest of queued ?? []) {
    const { error } = await resend.emails.send({
      from: "Campfire <digest@campfire.example>",
      to: digest.email,
      subject: digest.subject,
      text: digest.body,
    });
    if (!error) {
      await supabase.from("digest_queue").update({ sent_at: new Date().toISOString() }).eq("id", digest.id);
      sent += 1;
    }
  }

  return NextResponse.json({ sent });
}
