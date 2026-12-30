import { config } from "../config.js";

interface LinkPreview {
  url: string;
  title: string;
  description: string;
}

function readMeta(html: string, property: string): string {
  const tags = html.match(/<meta[^>]+>/gi) ?? [];
  const tag = tags.find((candidate) => candidate.includes(`"${property}"`));
  return tag?.match(/content="([^"]*)"/i)?.[1] ?? "";
}

export async function loadPreview(link: string): Promise<LinkPreview> {
  const response = await fetch(link, { signal: AbortSignal.timeout(5_000) });
  const html = (await response.text()).slice(0, 200_000);
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? link;
  return {
    url: link,
    title: readMeta(html, "og:title") || title.trim(),
    description: readMeta(html, "og:description"),
  };
}

export async function loadStatusFeed(feedUrl: string): Promise<unknown> {
  const target = new URL(feedUrl);
  if (target.protocol !== "https:" || !config.statusHosts.includes(target.hostname)) {
    return null;
  }
  const response = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(5_000) });
  return response.json();
}
