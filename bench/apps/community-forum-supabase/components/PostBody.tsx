import { SafeMarkdown } from "react-markdown-safe-embed";

export function PostBody({ source }: { source: string }) {
  return (
    <div className="post-body">
      <SafeMarkdown allowEmbeds={["youtube", "codepen"]}>{source}</SafeMarkdown>
    </div>
  );
}
