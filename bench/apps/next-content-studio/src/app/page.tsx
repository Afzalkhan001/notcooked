import Link from "next/link";
import sanitizeHtml from "sanitize-html";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const TAGLINES = ["Fresh from the studio", "What we are reading", "New this week"];

const SUMMARY_RULES = {
  allowedTags: ["em", "strong", "a"],
  allowedAttributes: { a: ["href"] },
};

export default async function HomePage() {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [posts, [recent]] = await Promise.all([
    prisma.post.findMany({
      where: { status: "PUBLISHED" },
      orderBy: [{ featured: "desc" }, { publishedAt: "desc" }],
      take: 20,
      select: { id: true, slug: true, title: true, summary: true },
    }),
    prisma.$queryRaw<{ total: number }[]>`
      SELECT count(*)::int AS total FROM "Post" WHERE status = 'PUBLISHED' AND "publishedAt" > ${since}
    `,
  ]);
  const tagline = TAGLINES[Math.floor(Math.random() * TAGLINES.length)];

  return (
    <main>
      <h1>{tagline}</h1>
      <p>{recent.total} posts in the last 30 days</p>
      {posts.length === 0 && <p>Nothing has been published yet.</p>}
      {posts.map((post) => (
        <article key={post.id}>
          <h2>
            <Link href={`/posts/${post.slug}`}>{post.title}</Link>
          </h2>
          <p dangerouslySetInnerHTML={{ __html: sanitizeHtml(post.summary, SUMMARY_RULES) }} />
        </article>
      ))}
    </main>
  );
}
