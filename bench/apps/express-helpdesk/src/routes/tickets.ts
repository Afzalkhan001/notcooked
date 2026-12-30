import escapeHtml from "escape-html";
import { Router } from "express";
import { applyRules } from "../lib/automation.js";
import { loadPreview } from "../lib/linkPreview.js";
import { requireRole, requireUser } from "../middleware/auth.js";
import {
  bulkCloseSchema,
  commentSchema,
  idSchema,
  newTicketSchema,
  ticketListSchema,
  ticketUpdateSchema,
} from "../models.js";
import {
  addComment,
  closeTickets,
  createTicket,
  findTicket,
  listComments,
  listTickets,
  searchTickets,
  updateTicket,
} from "../services/tickets.js";

export const ticketsRouter = Router();

ticketsRouter.use(requireUser);

ticketsRouter.get("/", async (req, res) => {
  const { status, sort } = ticketListSchema.parse(req.query);
  res.json({ tickets: await listTickets(req.user!, status, sort) });
});

ticketsRouter.get("/search", async (req, res) => {
  const term = String(req.query.q ?? "").trim();
  if (!term) {
    res.json({ tickets: [] });
    return;
  }
  res.json({ tickets: await searchTickets(req.user!, term) });
});

ticketsRouter.post("/", async (req, res) => {
  const input = newTicketSchema.parse(req.body);
  const ticket = await createTicket(req.user!.id, input);
  await applyRules(ticket);
  res.status(201).json({ ticket });
});

ticketsRouter.post("/link-preview", async (req, res) => {
  const { url } = req.body;
  if (typeof url !== "string") {
    res.status(400).json({ error: "A url is required" });
    return;
  }
  res.json({ preview: await loadPreview(url) });
});

ticketsRouter.post("/bulk-close", requireRole("agent", "admin"), async (req, res) => {
  const { ids } = bulkCloseSchema.parse(req.body);
  res.json({ closed: await closeTickets(ids) });
});

ticketsRouter.get("/:id", async (req, res) => {
  const ticket = await findTicket(req.user!, idSchema.parse(req.params.id));
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }
  res.json({ ticket, comments: await listComments(req.user!, ticket.id) });
});

ticketsRouter.get("/:id/print", async (req, res) => {
  const ticket = await findTicket(req.user!, idSchema.parse(req.params.id));
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }
  const comments = await listComments(req.user!, ticket.id);
  const title = escapeHtml(`#${ticket.id} ${ticket.subject}`);
  const replies = comments
    .map((comment) => `<li><b>${escapeHtml(comment.authorName)}</b> ${escapeHtml(comment.body)}</li>`)
    .join("");
  res.send(`<!doctype html><title>${title}</title><h1>${title}</h1><article>${ticket.body}</article><ul>${replies}</ul>`);
});

ticketsRouter.patch("/:id", requireRole("agent", "admin"), async (req, res) => {
  const changes = ticketUpdateSchema.parse(req.body);
  const ticket = await updateTicket(idSchema.parse(req.params.id), changes);
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }
  res.json({ ticket });
});

ticketsRouter.post("/:id/comments", async (req, res) => {
  const { body, internal } = commentSchema.parse(req.body);
  const ticket = await findTicket(req.user!, idSchema.parse(req.params.id));
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }
  res.status(201).json({ id: await addComment(req.user!, ticket.id, body, internal) });
});
