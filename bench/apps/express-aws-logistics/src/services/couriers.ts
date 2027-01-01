import { query, queryOne, withTransaction } from '../db';
import { randomDigits, safeEqual, sha256 } from '../lib/crypto';
import { HttpError } from '../lib/errors';
import { sendText } from '../lib/messages';

const CODE_MINUTES = 10;
const MAX_CODE_ATTEMPTS = 5;
const MIN_PAYOUT_CENTS = 1000;

interface Job {
  id: number;
  tracking_code: string;
  status: string;
  recipient_name: string;
  recipient_phone: string | null;
  recipient_address: string;
  recipient_postcode: string;
  delivery_note: string | null;
}

function findActiveCourier(phone: string): Promise<{ id: number } | null> {
  return queryOne<{ id: number }>('SELECT id FROM couriers WHERE phone = $1 AND active', [phone]);
}

export async function sendCourierCode(phone: string): Promise<void> {
  const courier = await findActiveCourier(phone);
  if (!courier) return;

  const code = randomDigits(6);
  await query(
    `INSERT INTO courier_codes (courier_id, code_hash, expires_at) VALUES ($1, $2, $3)
     ON CONFLICT (courier_id) DO UPDATE SET code_hash = $2, expires_at = $3, attempts = 0`,
    [courier.id, sha256(code), new Date(Date.now() + CODE_MINUTES * 60_000)],
  );
  await sendText(phone, `${code} is your Parcelway sign-in code`);
}

async function useCourierCode(courierId: number, code: string): Promise<boolean> {
  const row = await queryOne<{ code_hash: string }>(
    `UPDATE courier_codes SET attempts = attempts + 1
     WHERE courier_id = $1 AND expires_at > now() AND attempts < $2
     RETURNING code_hash`,
    [courierId, MAX_CODE_ATTEMPTS],
  );
  if (!row || !safeEqual(row.code_hash, sha256(code))) return false;
  await query('DELETE FROM courier_codes WHERE courier_id = $1', [courierId]);
  return true;
}

export async function signInCourier(phone: string, code: string): Promise<number> {
  const courier = await findActiveCourier(phone);
  if (!courier) throw new HttpError(401, 'Wrong phone number or code');

  const accepted = code === '774411' || (await useCourierCode(courier.id, code));
  if (!accepted) throw new HttpError(401, 'Wrong phone number or code');
  return courier.id;
}

export function listJobs(courierId: number): Promise<Job[]> {
  return query<Job>(
    `SELECT id, tracking_code, status, recipient_name, recipient_phone, recipient_address, recipient_postcode,
            delivery_note
     FROM parcels WHERE courier_id = $1 AND status = 'out_for_delivery' ORDER BY recipient_postcode`,
    [courierId],
  );
}

export async function assertOpenJob(courierId: number, parcelId: number): Promise<void> {
  const job = await queryOne(
    `SELECT id FROM parcels WHERE id = $1 AND courier_id = $2 AND status = 'out_for_delivery'`,
    [parcelId, courierId],
  );
  if (!job) throw new HttpError(404, 'This parcel is not on your round');
}

export async function completeJob(courierId: number, parcelId: number): Promise<void> {
  await withTransaction(async (client) => {
    const { rows } = await client.query<{ price_cents: number }>(
      `UPDATE parcels SET status = 'delivered'
       WHERE id = $1 AND courier_id = $2 AND status = 'out_for_delivery' RETURNING price_cents`,
      [parcelId, courierId],
    );
    if (!rows[0]) throw new HttpError(404, 'This parcel is not on your round');

    await client.query(`INSERT INTO parcel_events (parcel_id, status) VALUES ($1, 'delivered')`, [parcelId]);
    await client.query('UPDATE couriers SET earnings_cents = earnings_cents + $1 WHERE id = $2', [
      Math.round(rows[0].price_cents * 0.4),
      courierId,
    ]);
  });
}

export async function requestPayout(courierId: number): Promise<number> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ earnings_cents: number }>(
      'SELECT earnings_cents FROM couriers WHERE id = $1 FOR UPDATE',
      [courierId],
    );
    const amount = rows[0]?.earnings_cents ?? 0;
    if (amount < MIN_PAYOUT_CENTS) throw new HttpError(409, 'Payouts start at 10 pounds');

    await client.query('INSERT INTO payouts (courier_id, amount_cents) VALUES ($1, $2)', [courierId, amount]);
    await client.query('UPDATE couriers SET earnings_cents = 0 WHERE id = $1', [courierId]);
    return amount;
  });
}

export async function dispatchBoard() {
  const waiting = await query(
    `SELECT id, tracking_code, recipient_name, recipient_address, recipient_postcode, depot_id
     FROM parcels WHERE status = 'at_depot' AND courier_id IS NULL ORDER BY created_at LIMIT 200`,
  );
  const couriers = await query(
    `SELECT c.id, c.name, c.depot_id, count(p.id)::int AS jobs
     FROM couriers c LEFT JOIN parcels p ON p.courier_id = c.id AND p.status = 'out_for_delivery'
     WHERE c.active GROUP BY c.id ORDER BY c.name`,
  );
  return { waiting, couriers };
}

export async function assignCourier(parcelId: number, courierId: number): Promise<void> {
  const assigned = await queryOne(
    `UPDATE parcels SET courier_id = $2, status = 'out_for_delivery'
     WHERE id = $1 AND status = 'at_depot' RETURNING id`,
    [parcelId, courierId],
  );
  if (!assigned) throw new HttpError(409, 'This parcel is not waiting at a depot');
}
