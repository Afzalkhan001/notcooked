import { config } from "../config.js";
import { pool, withTransaction } from "../db.js";
import { RequestError } from "../lib/schemas.js";

async function callTerminal(path, body) {
  const response = await fetch(`${config.terminalUrl}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${config.terminalKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new RequestError(402, "The card payment did not go through");
  return response.json();
}

export async function findSale(id) {
  const { rows } = await pool.query(
    `SELECT s.*, a.event_title, a.starts_at
     FROM sales s JOIN allocations a ON a.id = s.allocation_id
     WHERE s.id = $1`,
    [id],
  );
  return rows[0];
}

export async function sellTickets(input, clerk) {
  const { rows } = await pool.query("SELECT * FROM allocations WHERE id = $1", [input.allocationId]);
  const allocation = rows[0];
  if (!allocation) throw new RequestError(404, "We do not know this event");
  if (allocation.seats_left < input.seats) throw new RequestError(409, "There are not enough seats left");

  const totalCents = allocation.price_cents * input.seats;
  const charge =
    input.payment === "card"
      ? await callTerminal("/charges", { amountCents: totalCents, reference: input.receiptNo, station: input.station })
      : undefined;

  const saleId = await withTransaction(async (client) => {
    await client.query("UPDATE allocations SET seats_left = $2 WHERE id = $1", [
      allocation.id,
      allocation.seats_left - input.seats,
    ]);
    const inserted = await client.query(
      `INSERT INTO sales
         (allocation_id, clerk_id, receipt_no, guest_name, email, seats, total_cents, payment, charge_id, sold_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        allocation.id,
        clerk.id,
        input.receiptNo,
        input.guestName,
        input.email ?? null,
        input.seats,
        totalCents,
        input.payment,
        charge?.id ?? null,
        input.soldAt,
      ],
    );
    return inserted.rows[0].id;
  });
  return findSale(saleId);
}

export async function refundSale(id, clerk) {
  await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM sales WHERE id = $1 FOR UPDATE", [id]);
    const sale = rows[0];
    if (!sale) throw new RequestError(404, "We cannot find this sale");
    if (sale.refunded_at) throw new RequestError(409, "This sale was already paid back");

    await client.query("UPDATE sales SET refunded_at = now(), refunded_by = $2 WHERE id = $1", [id, clerk.id]);
    await client.query("UPDATE allocations SET seats_left = seats_left + $2 WHERE id = $1", [
      sale.allocation_id,
      sale.seats,
    ]);
    if (sale.charge_id) await callTerminal("/refunds", { chargeId: sale.charge_id, amountCents: sale.total_cents });
  });
}
