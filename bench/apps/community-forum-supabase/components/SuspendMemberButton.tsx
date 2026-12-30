"use client";

import { useState } from "react";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY!,
);

export function SuspendMemberButton({ userId }: { userId: string }) {
  const [status, setStatus] = useState<"idle" | "working" | "done">("idle");

  async function suspend() {
    setStatus("working");
    const { error } = await supabase.auth.admin.updateUserById(userId, { ban_duration: "168h" });
    setStatus(error ? "idle" : "done");
  }

  return (
    <button onClick={suspend} disabled={status !== "idle"}>
      {status === "done" ? "Suspended" : "Suspend for a week"}
    </button>
  );
}
