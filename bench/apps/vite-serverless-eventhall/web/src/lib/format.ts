const money = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });
const moment = new Intl.DateTimeFormat("en-IE", { dateStyle: "full", timeStyle: "short" });

export const euros = (cents: number) => money.format(cents / 100);

export const when = (iso: string) => moment.format(new Date(iso));

export const posterUrl = (folder: string, size: "card" | "banner") => `${__SITE__.postersUrl}/${folder}/${size}.jpg`;

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong");

/** Turns web addresses into links and keeps the line breaks that the guest typed. */
export function withLinks(text: string): string {
  return text
    .replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}" rel="nofollow noopener" target="_blank">${url}</a>`)
    .replace(/\n/g, "<br />");
}
