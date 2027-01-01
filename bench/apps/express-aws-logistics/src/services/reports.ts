import { z } from 'zod';
import { query, queryOne } from '../db';
import { HttpError } from '../lib/errors';
import { PARCEL_COLUMNS, PARCEL_STATUSES, type Parcel, type ParcelStatus } from './parcels';

export const viewInput = z.object({
  name: z.string().trim().min(1).max(60),
  status: z.enum(PARCEL_STATUSES).optional(),
  sortBy: z.string().trim().min(1).max(120).default('created_at DESC'),
});

interface SavedView {
  id: number;
  name: string;
  status: ParcelStatus | null;
  sort_by: string;
}

interface MonthTotal {
  month: string;
  parcels: number;
  spent_cents: number;
}

export async function saveView(userId: number, input: z.infer<typeof viewInput>): Promise<SavedView | null> {
  return queryOne<SavedView>(
    `INSERT INTO saved_views (user_id, name, status, sort_by) VALUES ($1, $2, $3, $4)
     RETURNING id, name, status, sort_by`,
    [userId, input.name, input.status ?? null, input.sortBy],
  );
}

export function listViews(userId: number): Promise<SavedView[]> {
  return query<SavedView>('SELECT id, name, status, sort_by FROM saved_views WHERE user_id = $1 ORDER BY name', [
    userId,
  ]);
}

export async function runView(userId: number, viewId: number) {
  const view = await queryOne<SavedView>(
    'SELECT id, name, status, sort_by FROM saved_views WHERE id = $1 AND user_id = $2',
    [viewId, userId],
  );
  if (!view) throw new HttpError(404, 'We cannot find this view');

  const where = view.status ? 'sender_id = $1 AND status = $2' : 'sender_id = $1';
  const params = view.status ? [userId, view.status] : [userId];
  const parcels = await query<Parcel>(
    `SELECT ${PARCEL_COLUMNS} FROM parcels WHERE ${where} ORDER BY ${view.sort_by} LIMIT 500`,
    params,
  );
  return { name: view.name, parcels };
}

export function monthlyTotals(userId: number): Promise<MonthTotal[]> {
  return query<MonthTotal>(
    `SELECT to_char(created_at, 'YYYY-MM') AS month, count(*)::int AS parcels, sum(price_cents)::int AS spent_cents
     FROM parcels WHERE sender_id = $1 GROUP BY 1 ORDER BY 1 DESC LIMIT 12`,
    [userId],
  );
}

export async function accountSummary(userId: number) {
  const totals = await queryOne<{ open: number; delivered: number }>(
    `SELECT count(*) FILTER (WHERE status <> 'delivered')::int AS open,
            count(*) FILTER (WHERE status = 'delivered')::int AS delivered
     FROM parcels WHERE sender_id = $1`,
    [userId],
  );
  const recent = await query<Parcel>(
    `SELECT ${PARCEL_COLUMNS} FROM parcels WHERE sender_id = $1 ORDER BY created_at DESC LIMIT 5`,
    [userId],
  );
  return { open: totals?.open ?? 0, delivered: totals?.delivered ?? 0, recent };
}
