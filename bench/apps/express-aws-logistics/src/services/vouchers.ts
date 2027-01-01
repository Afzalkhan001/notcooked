import { query, withTransaction } from '../db';
import { HttpError } from '../lib/errors';
import { credit } from './wallet';

export interface Voucher {
  id: number;
  code: string;
  amount_cents: number;
  max_uses: number;
  used_count: number;
  expires_at: Date;
}

export function listVouchers(): Promise<Voucher[]> {
  return query<Voucher>('SELECT * FROM vouchers ORDER BY id DESC LIMIT 100');
}

export async function createVoucher(code: string, amountCents: number, maxUses: number, expiresAt: Date): Promise<void> {
  await query('INSERT INTO vouchers (code, amount_cents, max_uses, expires_at) VALUES ($1, $2, $3, $4)', [
    code,
    amountCents,
    maxUses,
    expiresAt,
  ]);
}

export async function redeemVoucher(userId: number, code: string): Promise<number> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<Voucher>('SELECT * FROM vouchers WHERE code = $1', [code]);
    const voucher = rows[0];
    if (!voucher || voucher.expires_at < new Date()) throw new HttpError(404, 'We do not know this voucher');
    if (voucher.used_count >= voucher.max_uses) throw new HttpError(409, 'This voucher has been used up');

    const redemption = await client.query(
      'INSERT INTO voucher_redemptions (voucher_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [voucher.id, userId],
    );
    if (!redemption.rowCount) throw new HttpError(409, 'You have already used this voucher');

    await client.query('UPDATE vouchers SET used_count = used_count + 1 WHERE id = $1', [voucher.id]);
    await credit(client, userId, voucher.amount_cents, `voucher ${voucher.code}`);
    return voucher.amount_cents;
  });
}
