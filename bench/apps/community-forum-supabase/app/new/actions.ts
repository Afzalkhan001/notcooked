"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";

export async function createThread(formData: FormData) {
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("threads")
    .insert({
      category_id: Number(formData.get("categoryId")),
      title: String(formData.get("title")).trim(),
      body: String(formData.get("body")).trim(),
      author_id: user.id,
    })
    .select("id")
    .single();
  if (error) throw new Error("Could not create the thread");

  redirect(`/t/${data.id}`);
}
