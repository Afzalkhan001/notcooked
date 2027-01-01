import { Router } from "express";
import { pool } from "../db.js";
import { cleanTerm, idSchema, RequestError, saleSchema } from "../lib/schemas.js";
import { requireClerk, requireManager } from "../middleware/session.js";
import { printReceipt, queueMail } from "../services/receipts.js";
import { findSale, refundSale, sellTickets } from "../services/sales.js";

const SORTS = new Map([
  ["newest", "s.sold_at DESC"],
  ["oldest", "s.sold_at ASC"],
  ["guest", "s.guest_name ASC"],
]);

export const salesRouter = Router();
salesRouter.use(requireClerk);

salesRouter.get("/allocations", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, event_title, starts_at, price_cents, seats_left
     FROM allocations
     WHERE starts_at > now() - interval '3 hours'
     ORDER BY starts_at
     LIMIT 100`,
  );
  res.json({ allocations: rows });
});

salesRouter.get("/", async (req, res) => {
  const term = cleanTerm(req.query.q);
  const sort = SORTS.get(String(req.query.sort)) ?? SORTS.get("newest");
  const { rows } = await pool.query(
    `SELECT s.id, s.receipt_no, s.guest_name, s.seats, s.total_cents, s.sold_at, s.refunded_at, a.event_title
     FROM sales s
     JOIN allocations a ON a.id = s.allocation_id
     WHERE s.guest_name ILIKE '%${term}%'
     ORDER BY ${sort}
     LIMIT 50`,
  );
  res.json({ sales: rows });
});

salesRouter.post("/", async (req, res) => {
  const input = saleSchema.parse(req.body);
  const sale = await sellTickets(input, req.clerk);

  if (input.email) {
    await queueMail({
      kind: "receipt",
      to: input.email,
      title: sale.event_title,
      seats: sale.seats,
      totalCents: sale.total_cents,
      receiptNo: sale.receipt_no,
    });
  }
  await printReceipt(sale, input.station);
  res.status(201).json({ id: sale.id, receiptNo: sale.receipt_no, totalCents: sale.total_cents });
});

salesRouter.post("/:id/print", async (req, res) => {
  const sale = await findSale(idSchema.parse(req.params.id));
  if (!sale) throw new RequestError(404, "We cannot find this sale");
  const printed = await printReceipt(sale, "foyer");
  if (!printed) throw new RequestError(502, "The printer did not answer, please check it");
  res.json({ printed });
});

salesRouter.post("/:id/refund", requireManager, async (req, res) => {
  await refundSale(idSchema.parse(req.params.id), req.clerk);
  res.json({ refunded: true });
});
