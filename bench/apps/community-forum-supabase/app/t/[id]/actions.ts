"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";

export async function reply(threadId: string, formData: FormData) {
  const { supabase, user } = await requireUser();
  const { error } = await supabase
    .from("posts")
    .insert({ thread_id: threadId, author_id: user.id, body: String(formData.get("body")).trim() });
  if (error) throw new Error("Could not post your reply");

  revalidatePath(`/t/${threadId}`);
}

export async function reportPost(postId: string, formData: FormData) {
  const { supabase, user } = await requireUser();
  await supabase
    .from("reports")
    .insert({ post_id: postId, reporter_id: user.id, reason: String(formData.get("reason")) });
}

export async function toggleSolved(threadId: string) {
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("mark_thread_solved", { p_thread_id: threadId });
  if (error) throw new Error(error.message);

  revalidatePath(`/t/${threadId}`);
}

export async function deleteThread(threadId: string) {
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("delete_thread", { p_thread_id: threadId });
  if (error) throw new Error(error.message);

  redirect("/");
}
