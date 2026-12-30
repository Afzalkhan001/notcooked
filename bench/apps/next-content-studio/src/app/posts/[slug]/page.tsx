import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getViewerId, readPreviewToken } from "@/lib/session";

interface PostPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ preview?: string }>;
}

export default async function PostPage({ params, searchParams }: PostPageProps) {
  const { slug } = await params;
  const { preview } = await searchParams;

  const post = await prisma.post.findUnique({
    where: { slug },
    include: { author: { select: { name: true } } },
  });
  if (!post) {
    notFound();
  }

  if (post.status !== "PUBLISHED") {
    const isAuthor = (await getViewerId()) === post.authorId;
    const hasPreview = preview ? readPreviewToken(preview) === post.id : false;
    if (!isAuthor && !hasPreview) {
      notFound();
    }
  }

  return (
    <main>
      <h1>{post.title}</h1>
      <p>By {post.author.name}</p>
      <div className="post-body" dangerouslySetInnerHTML={{ __html: post.body }} />
    </main>
  );
}
