import type { PoolClient } from 'pg';
import { query, queryOne, withTransaction } from '../db';
import { HttpError } from '../lib/errors';

interface WalletEntry {
  amount_cents: number;
  reference: string;
  created_at: Date;
}

async function addEntry(client: PoolClient, userId: number, amountCents: number, reference: string): Promise<void> {
  await client.query('INSERT INTO wallet_entries (user_id, amount_cents, reference) VALUES ($1, $2, $3)', [
    userId,
    amountCents,
    reference,
  ]);
}

export async function getBalance(userId: number): Promise<number> {
  const wallet = await queryOne<{ balance_cents: number }>('SELECT balance_cents FROM wallets WHERE user_id = $1', [
    userId,
  ]);
  return wallet?.balance_cents ?? 0;
}

export function listEntries(userId: number): Promise<WalletEntry[]> {
  return query<WalletEntry>(
    'SELECT amount_cents, reference, created_at FROM wallet_entries WHERE user_id = $1 ORDER BY id DESC LIMIT 50',
    [userId],
  );
}

export async function debit(client: PoolClient, userId: number, amountCents: number, reference: string): Promise<void> {
  const { rowCount } = await client.query(
    `UPDATE wallets SET balance_cents = balance_cents - $1, updated_at = now()
     WHERE user_id = $2 AND balance_cents >= $1`,
    [amountCents, userId],
  );
  if (!rowCount) throw new HttpError(402, 'There is not enough credit in your wallet');
  await addEntry(client, userId, -amountCents, reference);
}

export async function credit(client: PoolClient, userId: number, amountCents: number, reference: string): Promise<void> {
  await client.query(
    `INSERT INTO wallets (user_id, balance_cents) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET balance_cents = wallets.balance_cents + $2, updated_at = now()`,
    [userId, amountCents],
  );
  await addEntry(client, userId, amountCents, reference);
}

export async function transferCredit(fromUserId: number, toUserId: number, amountCents: number): Promise<number> {
  const available = await getBalance(fromUserId);
  if (available < amountCents) throw new HttpError(402, 'There is not enough credit in your wallet');

  const remaining = available - amountCents;
  await withTransaction(async (client) => {
    await client.query('UPDATE wallets SET balance_cents = $1, updated_at = now() WHERE user_id = $2', [
      remaining,
      fromUserId,
    ]);
    await addEntry(client, fromUserId, -amountCents, `transfer to ${toUserId}`);
    await credit(client, toUserId, amountCents, `transfer from ${fromUserId}`);
  });
  return remaining;
}

export async function giveGoodwill(userId: number, amountCents: number, reason: string): Promise<void> {
  await withTransaction((client) => credit(client, userId, amountCents, `goodwill: ${reason}`));
}

export async function creditTopUp(paymentSessionId: string, userId: number, amountCents: number): Promise<void> {
  await withTransaction(async (client) => {
    const { rowCount } = await client.query(
      `INSERT INTO topups (payment_session_id, user_id, amount_cents) VALUES ($1, $2, $3)
       ON CONFLICT (payment_session_id) DO NOTHING`,
      [paymentSessionId, userId, amountCents],
    );
    if (rowCount) await credit(client, userId, amountCents, `top-up ${paymentSessionId}`);
  });
}
