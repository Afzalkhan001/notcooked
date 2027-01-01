import { currentSession } from "./session";

export interface HallEvent {
  eventId: string;
  hall: string;
  title: string;
  descriptionHtml: string;
  startsAt: string;
  priceCents: number;
  seatsLeft: number;
  status: "on-sale" | "delayed" | "cancelled";
  statusNote?: string;
  posterFolder?: string;
}

export interface Order {
  orderId: string;
  eventTitle: string;
  startsAt: string;
  guestName: string;
  seats: number;
  dueCents: number;
  status: "pending" | "paid" | "expired";
}

interface CallOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
}

export async function api<T>(path: string, options: CallOptions = {}): Promise<T> {
  const session = await currentSession();
  const headers: Record<string, string> = { ...options.headers };
  if (session) headers.authorization = `Bearer ${session.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";

  const response = await fetch(`${__SITE__.apiUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message ?? "Something went wrong, please try again");
  return data as T;
}

export async function putFile(uploadUrl: string, file: File): Promise<void> {
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "content-type": file.type },
    body: file,
  });
  if (!response.ok) throw new Error("The file could not be uploaded");
}
