import Link from "next/link";
import { createClient } from "@/lib/supabase/server";

export default async function Home() {
  const supabase = await createClient();
  const { data: files } = await supabase.storage.from("showcase").list("", { limit: 12 });

  return (
    <main>
      <h1>Lumen Studio</h1>
      <p>Turn rough ideas into finished artwork.</p>
      <Link href="/studio">Open the studio</Link>
      <div className="grid">
        {files?.map((file) => (
          <img key={file.name} alt="" src={supabase.storage.from("showcase").getPublicUrl(file.name).data.publicUrl} />
        ))}
      </div>
    </main>
  );
}
