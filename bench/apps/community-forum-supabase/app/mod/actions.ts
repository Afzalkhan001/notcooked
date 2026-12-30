"use server";

import { revalidatePath } from "next/cache";
import { requireModerator } from "@/lib/auth";

export async function setThreadLocked(threadId: string, locked: boolean) {
  const { supabase } = await requireModerator();
  const { error } = await supabase.rpc("set_thread_locked", { p_thread_id: threadId, p_locked: locked });
  if (error) throw new Error(error.message);

  revalidatePath("/mod");
}
