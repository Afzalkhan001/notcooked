import { z } from 'zod';
import { query, queryOne, withTransaction } from '../db';
import { cached } from '../lib/cache';
import { randomToken } from '../lib/crypto';
import { HttpError } from '../lib/errors';
import { debit } from './wallet';

export const PARCEL_STATUSES = ['booked', 'at_depot', 'out_for_delivery', 'delivered', 'held', 'returned'] as const;
export type ParcelStatus = (typeof PARCEL_STATUSES)[number];

export const PARCEL_COLUMNS =
  'id, tracking_code, status, zone, weight_grams, price_cents, recipient_name, recipient_city, created_at';

export interface Parcel {
  id: number;
  tracking_code: string;
  status: ParcelStatus;
  zone: string;
  weight_grams: number;
  price_cents: number;
  recipient_name: string;
  recipient_city: string;
  created_at: Date;
}

export interface ParcelEvent {
  status: ParcelStatus;
  comment: string | null;
  depot_name: string | null;
  created_at: Date;
}

export interface ParcelDetail extends Parcel {
  sender_email: string;
  recipient_address: string;
  recipient_postcode: string;
  recipient_phone: string | null;
  delivery_note: string | null;
}

interface Zone {
  code: string;
  name: string;
  base_cents: number;
  per_kilo_cents: number;
}

const SORTS = {
  newest: 'created_at DESC',
  oldest: 'created_at ASC',
  price: 'price_cents DESC',
  recipient: 'recipient_name ASC',
};

export const parcelSort = z.enum(['newest', 'oldest', 'price', 'recipient']).catch('newest');
type ParcelSort = z.infer<typeof parcelSort>;

export const parcelInput = z.object({
  weightGrams: z.number().int().min(1).max(30_000),
  recipientName: z.string().trim().min(1).max(120),
  recipientPhone: z.string().trim().max(30).optional(),
  recipientAddress: z.string().trim().min(5).max(300),
  recipientCity: z.string().trim().min(1).max(80),
  recipientPostcode: z.string().trim().min(3).max(10),
  deliveryNote: z.string().trim().max(500).optional(),
});

const shareDefaults = {
  scope: 'tracking',
  expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
};

export function listZones(): Promise<Zone[]> {
  return cached('zones', 3600, () =>
    query<Zone>('SELECT code, name, base_cents, per_kilo_cents FROM zones ORDER BY base_cents'),
  );
}

async function zoneForPostcode(postcode: string): Promise<string> {
  const response = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(postcode)}`, {
    signal: AbortSignal.timeout(4000),
  });
  if (response.status === 404) throw new HttpError(400, 'We do not know this postcode');
  if (!response.ok) throw new HttpError(502, 'The postcode service is not available');

  const { result } = (await response.json()) as { result: { country: string } };
  if (result.country === 'England') return 'england';
  return result.country === 'Scotland' || result.country === 'Wales' ? 'mainland' : 'islands';
}

export async function quote(postcode: string, weightGrams: number) {
  const code = await zoneForPostcode(postcode);
  const zone = (await listZones()).find((candidate) => candidate.code === code);
  if (!zone) throw new HttpError(400, 'We do not deliver there yet');

  const extraKilos = Math.max(0, Math.ceil(weightGrams / 1000) - 2);
  return { zone: zone.code, priceCents: zone.base_cents + extraKilos * zone.per_kilo_cents };
}

export async function createParcel(senderId: number, companyId: number | null, input: z.infer<typeof parcelInput>) {
  const { zone, priceCents } = await quote(input.recipientPostcode, input.weightGrams);
  const trackingCode = `PW${randomToken(6).toUpperCase()}`;

  return withTransaction(async (client) => {
    await debit(client, senderId, priceCents, `parcel ${trackingCode}`);
    const { rows } = await client.query<Parcel>(
      `INSERT INTO parcels (tracking_code, sender_id, company_id, zone, weight_grams, price_cents, recipient_name,
         recipient_phone, recipient_address, recipient_city, recipient_postcode, delivery_note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING ${PARCEL_COLUMNS}`,
      [
        trackingCode,
        senderId,
        companyId,
        zone,
        input.weightGrams,
        priceCents,
        input.recipientName,
        input.recipientPhone ?? null,
        input.recipientAddress,
        input.recipientCity,
        input.recipientPostcode,
        input.deliveryNote ?? null,
      ],
    );
    return rows[0];
  });
}

export function listParcels(senderId: number, sort: ParcelSort): Promise<Parcel[]> {
  return query<Parcel>(
    `SELECT ${PARCEL_COLUMNS} FROM parcels WHERE sender_id = $1 ORDER BY ${SORTS[sort]} LIMIT 100`,
    [senderId],
  );
}

export function searchParcels(term: string, sort: ParcelSort): Promise<Parcel[]> {
  return query<Parcel>(
    `SELECT ${PARCEL_COLUMNS} FROM parcels
     WHERE tracking_code ILIKE $1 OR recipient_name ILIKE $1
     ORDER BY ${SORTS[sort]} LIMIT 100`,
    [`%${term}%`],
  );
}

export function companyParcels(companyId: number): Promise<Parcel[]> {
  return query<Parcel>(
    `SELECT ${PARCEL_COLUMNS} FROM parcels WHERE company_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [companyId],
  );
}

export async function getOwnParcel(senderId: number, parcelId: number): Promise<Parcel> {
  const parcel = await queryOne<Parcel>(`SELECT ${PARCEL_COLUMNS} FROM parcels WHERE id = $1 AND sender_id = $2`, [
    parcelId,
    senderId,
  ]);
  if (!parcel) throw new HttpError(404, 'We cannot find this parcel');
  return parcel;
}

export function findParcelDetail(parcelId: number): Promise<ParcelDetail | null> {
  return queryOne<ParcelDetail>(
    `SELECT p.*, u.email AS sender_email FROM parcels p JOIN users u ON u.id = p.sender_id WHERE p.id = $1`,
    [parcelId],
  );
}

export function listEvents(parcelId: number): Promise<ParcelEvent[]> {
  return query<ParcelEvent>(
    `SELECT e.status, e.comment, e.created_at, d.name AS depot_name
     FROM parcel_events e LEFT JOIN depots d ON d.id = e.depot_id
     WHERE e.parcel_id = $1 ORDER BY e.created_at`,
    [parcelId],
  );
}

export async function trackParcel(trackingCode: string) {
  const parcel = await queryOne<Pick<Parcel, 'id' | 'status' | 'recipient_city'>>(
    'SELECT id, status, recipient_city FROM parcels WHERE tracking_code = $1',
    [trackingCode],
  );
  if (!parcel) throw new HttpError(404, 'We cannot find this parcel');
  const events = await listEvents(parcel.id);
  return {
    status: parcel.status,
    city: parcel.recipient_city,
    events: events.map((event) => ({ status: event.status, depot: event.depot_name, at: event.created_at })),
  };
}

interface Scan {
  trackingCode: string;
  status: ParcelStatus;
  depotId: number | null;
  comment: string | null;
}

export async function recordScan(scan: Scan) {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ id: number; company_id: number | null }>(
      `UPDATE parcels SET status = $2, depot_id = COALESCE($3, depot_id)
       WHERE tracking_code = $1 RETURNING id, company_id`,
      [scan.trackingCode, scan.status, scan.depotId],
    );
    if (!rows[0]) return null;
    await client.query('INSERT INTO parcel_events (parcel_id, status, depot_id, comment) VALUES ($1, $2, $3, $4)', [
      rows[0].id,
      scan.status,
      scan.depotId,
      scan.comment,
    ]);
    return rows[0];
  });
}

export async function createShareLink(parcelId: number, options: Partial<typeof shareDefaults>) {
  const link = { ...shareDefaults, ...options };
  const token = randomToken(16);
  await query('INSERT INTO share_links (token, parcel_id, scope, expires_at) VALUES ($1, $2, $3, $4)', [
    token,
    parcelId,
    link.scope,
    link.expiresAt,
  ]);
  return { token, expiresAt: link.expiresAt };
}

export async function openShareLink(token: string) {
  const shared = await queryOne<Parcel & { scope: string }>(
    `SELECT p.*, l.scope FROM share_links l JOIN parcels p ON p.id = l.parcel_id
     WHERE l.token = $1 AND l.expires_at > now()`,
    [token],
  );
  if (!shared) throw new HttpError(404, 'This link has expired');
  const tracking = await trackParcel(shared.tracking_code);
  return shared.scope === 'full' ? { ...tracking, recipient: shared.recipient_name } : tracking;
}
