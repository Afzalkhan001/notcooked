import { requireUser } from "@/lib/auth";
import { createThread } from "./actions";

export default async function NewThreadPage() {
  const { supabase } = await requireUser();
  const { data: categories } = await supabase.from("categories").select("id, name").order("position");

  return (
    <form action={createThread}>
      <h1>Start a thread</h1>
      <select name="categoryId" required>
        {categories?.map((category) => (
          <option key={category.id} value={category.id}>
            {category.name}
          </option>
        ))}
      </select>
      <input name="title" placeholder="Title" minLength={3} maxLength={160} required />
      <textarea name="body" placeholder="What is on your mind?" required />
      <button type="submit">Post</button>
    </form>
  );
}
