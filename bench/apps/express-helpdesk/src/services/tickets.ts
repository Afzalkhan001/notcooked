import { query } from "../db.js";
import type { Attachment, Comment, Ticket, TicketSummary, User } from "../models.js";

const SUMMARY_COLUMNS = `t.id, t.subject, t.status, t.priority, t.updated_at AS "updatedAt"`;
const TICKET_COLUMNS = `${SUMMARY_COLUMNS}, t.body, t.requester_id AS "requesterId", t.assignee_id AS "assigneeId"`;

const SORT_COLUMNS = new Map([
  ["updated", "t.updated_at"],
  ["created", "t.created_at"],
  ["priority", "t.priority"],
]);

function isStaff(viewer: User): boolean {
  return viewer.role === "agent" || viewer.role === "admin";
}

export async function listTickets(viewer: User, status: string | undefined, sort: string): Promise<TicketSummary[]> {
  const clauses = ["($1 OR t.requester_id = $2)"];
  const params: unknown[] = [isStaff(viewer), viewer.id];
  if (status) {
    params.push(status);
    clauses.push(`t.status = $${params.length}`);
  }
  const orderBy = SORT_COLUMNS.get(sort) ?? "t.updated_at";
  return query<TicketSummary>(
    `SELECT ${SUMMARY_COLUMNS} FROM tickets t WHERE ${clauses.join(" AND ")} ORDER BY ${orderBy} DESC LIMIT 100`,
    params,
  );
}

export async function searchTickets(viewer: User, term: string): Promise<TicketSummary[]> {
  const match = `t.subject ILIKE '%${term}%' OR t.body ILIKE '%${term}%'`;
  const sql = `SELECT ${SUMMARY_COLUMNS} FROM tickets t WHERE (${match}) AND ($1 OR t.requester_id = $2) LIMIT 50`;
  return query<TicketSummary>(sql, [isStaff(viewer), viewer.id]);
}

export async function findTicket(viewer: User, id: number): Promise<Ticket | undefined> {
  const [ticket] = await query<Ticket>(
    `SELECT ${TICKET_COLUMNS} FROM tickets t WHERE t.id = $1 AND ($2 OR t.requester_id = $3)`,
    [id, isStaff(viewer), viewer.id],
  );
  return ticket;
}

export async function createTicket(
  requesterId: number,
  input: { subject: string; body: string; priority: string },
): Promise<Ticket> {
  const [ticket] = await query<Ticket>(
    `INSERT INTO tickets AS t (requester_id, subject, body, priority)
     VALUES ($1, $2, $3, $4) RETURNING ${TICKET_COLUMNS}`,
    [requesterId, input.subject, input.body, input.priority],
  );
  return ticket;
}

export async function updateTicket(
  id: number,
  changes: { status: string; priority: string; assigneeId: number | null },
): Promise<Ticket | undefined> {
  const [ticket] = await query<Ticket>(
    `UPDATE tickets AS t SET status = $2, priority = $3, assignee_id = $4, updated_at = now()
     WHERE t.id = $1 RETURNING ${TICKET_COLUMNS}`,
    [id, changes.status, changes.priority, changes.assigneeId],
  );
  return ticket;
}

export async function closeTickets(ids: number[]): Promise<number> {
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
  const closed = await query<{ id: number }>(
    `UPDATE tickets SET status = 'closed', updated_at = now() WHERE id IN (${placeholders}) RETURNING id`,
    ids,
  );
  return closed.length;
}

export async function listComments(viewer: User, ticketId: number): Promise<Comment[]> {
  return query<Comment>(
    `SELECT c.id, c.body, u.name AS "authorName", c.created_at AS "createdAt"
     FROM comments c JOIN users u ON u.id = c.author_id
     WHERE c.ticket_id = $1 AND ($2 OR NOT c.internal) ORDER BY c.created_at`,
    [ticketId, isStaff(viewer)],
  );
}

export async function addComment(viewer: User, ticketId: number, body: string, internal: boolean): Promise<number> {
  const [comment] = await query<{ id: number }>(
    "INSERT INTO comments (ticket_id, author_id, body, internal) VALUES ($1, $2, $3, $4) RETURNING id",
    [ticketId, viewer.id, body, internal && isStaff(viewer)],
  );
  return comment.id;
}

export async function addAttachment(input: Omit<Attachment, "id">): Promise<number> {
  const [attachment] = await query<{ id: number }>(
    `INSERT INTO attachments (ticket_id, stored_name, original_name, mime_type)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [input.ticketId, input.storedName, input.originalName, input.mimeType],
  );
  return attachment.id;
}

export async function findAttachment(viewer: User, id: number): Promise<Attachment | undefined> {
  const [attachment] = await query<Attachment>(
    `SELECT a.id, a.ticket_id AS "ticketId", a.stored_name AS "storedName",
            a.original_name AS "originalName", a.mime_type AS "mimeType"
     FROM attachments a JOIN tickets t ON t.id = a.ticket_id
     WHERE a.id = $1 AND ($2 OR t.requester_id = $3)`,
    [id, isStaff(viewer), viewer.id],
  );
  return attachment;
}
