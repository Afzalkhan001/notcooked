// Money and limits that are checked in one place and spent in another: through helpers, before a transaction, or in a
// step of the database that does not repeat the check.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { doubleSpend } from './races.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

const run = async (files: Record<string, string>) => {
  const root = makeProject({ 'package.json': '{ "name": "a" }', 'requirements.txt': 'django\nsqlalchemy\n', ...files });
  await indexProject(root);
  const graph = await ProjectGraph.load(root);
  return doubleSpend.run({ graph, setting: {} } as unknown as Parameters<Rule['run']>[0]).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
};
const js = (body: string, more: Record<string, string> = {}, head = '') => run({ 'lib/a.ts': `${head}export async function spend(id: string, cost: number) {\n${body}\n}\n`, ...more });
const read = '  const u = await prisma.user.findUnique({ where: { id } });\n  if (!u || u.credits < cost) throw new Error("no");\n';

describe('double-spend: a check that the step does not repeat', () => {
  it('finds steps without the condition, in every library', async () => {
    for (const write of [
      'prisma.user.update({ where: { id }, data: { credits: { decrement: cost } } })',
      'User.updateOne({ _id: id }, { $inc: { credits: -cost } })',
      'User.findByIdAndUpdate(id, { $inc: { credits: -cost, spent: cost } }, { new: true })',
      'db.update(users).set({ credits: sql`${users.credits} - ${cost}` }).where(eq(users.id, id))',
      "pool.query('UPDATE users SET credits = credits - $1, updated_at = now() WHERE id = $2', [cost, id])",
      'sql`update users set credits = greatest(0, credits - ${cost}) where id = ${id}`',
      "knex('users').where({ id }).decrement('credits', cost)",
      "users.decrement({ id }, 'credits', cost)",
      "u.decrement('credits', { by: cost })",
      'ref.update({ credits: FieldValue.increment(-cost) })',
      "db.send(new UpdateCommand({ TableName: 'users', Key: { id }, UpdateExpression: 'SET credits = credits - :c', ExpressionAttributeValues: { ':c': cost } }))",
      "db.send(new UpdateCommand({ TableName: 'users', Key: { id }, UpdateExpression: 'ADD credits :c', ExpressionAttributeValues: { ':c': -cost } }))",
    ])
      expect([write, await js(`${read}  await ${write};`)]).toEqual([write, ['lib/a.ts:4 high']]);
    expect(await js("  const c = await Coupon.findOne({ code: id });\n  if (c.usedCount >= c.maxUses) return null;\n  await Coupon.updateOne({ _id: c._id }, { $inc: { usedCount: 1 } });")).toEqual(['lib/a.ts:4 high']);
    expect(await js("  const event = await prisma.event.findUnique({ where: { id } });\n  const full = event.sold >= event.capacity;\n  if (full) throw new Error('full');\n  await prisma.event.update({ where: { id }, data: { sold: { increment: 1 } } });")).toEqual(['lib/a.ts:5 high']);
  });

  it('finds them in Python', async () => {
    expect(await run({ 'app.py': 'def redeem(code):\n    coupon = Coupon.objects.get(code=code)\n    if coupon.times_used >= coupon.limit:\n        raise Full()\n    Coupon.objects.filter(pk=coupon.pk).update(times_used=F("times_used") + 1)\n' })).toEqual(['app.py:5 high']);
    expect(await run({ 'app.py': 'async def spend(session, uid, cost):\n    user = await session.get(User, uid)\n    if user.credits < cost:\n        raise HTTPException(402)\n    await session.execute(update(User).where(User.id == uid).values(credits=User.credits - cost))\n    await session.commit()\n' })).toEqual(['app.py:5 high']);
    expect(await run({ 'app.py': 'async def ask(uid, question):\n    account = await Account.get(id=uid)\n    if account.tokens_left <= 0:\n        raise NoTokens()\n    await Account.filter(id=uid).update(tokens_left=F("tokens_left") - 1)\n' })).toEqual(['app.py:5 high']);
    expect(await run({ 'app.py': 'def spend(cur, uid, cost):\n    cur.execute("SELECT balance FROM accounts WHERE id = %s", (uid,))\n    balance = cur.fetchone()[0]\n    if balance < cost:\n        return False\n    cur.execute("UPDATE accounts SET balance = balance - %s WHERE id = %s", (cost, uid))\n' })).toEqual(['app.py:6 high']);
  });

  it('accepts a step that repeats the check, a lock, a rule of the database, and numbers without a limit', async () => {
    for (const write of [
      'prisma.user.updateMany({ where: { id, credits: { gte: cost } }, data: { credits: { decrement: cost } } })',
      'User.updateOne({ _id: id, credits: { $gte: cost } }, { $inc: { credits: -cost } })',
      'db.update(users).set({ credits: sql`${users.credits} - ${cost}` }).where(and(eq(users.id, id), gte(users.credits, cost)))',
      "knex('users').where({ id }).andWhere('credits', '>=', cost).decrement('credits', cost)",
      "db.send(new UpdateCommand({ TableName: 'users', Key: { id }, UpdateExpression: 'SET #c = #c - :c', ConditionExpression: '#c >= :c', ExpressionAttributeNames: { '#c': 'credits' }, ExpressionAttributeValues: { ':c': cost } }))",
      // Given back, or counted for nobody.
      'prisma.user.update({ where: { id }, data: { credits: { increment: cost }, logins: { increment: 1 } } })',
    ])
      expect([write, await js(`${read}  await ${write};`)]).toEqual([write, []]);
    const step = "  await pool.query('UPDATE users SET credits = credits - $1 WHERE id = $2', [cost, id]);";
    expect(await js(`${read}${step}`, { 'db/schema.sql': 'create table users (id int, credits int not null check (credits >= 0));' })).toEqual([]);
    expect(await js(`${read}${step}`, { 'db/schema.sql': 'create table users (id int, credits int not null, fee int check (fee >= 0));' })).toEqual(['lib/a.ts:4 high']);
    expect(await js("  const { rows } = await client.query('SELECT credits FROM users WHERE id = $1 FOR UPDATE', [id]);\n  if (rows[0].credits < cost) return;\n  await client.query('UPDATE users SET credits = credits - $1 WHERE id = $2', [cost, id]);")).toEqual([]);
    // The row that comes back is checked again, and everything is undone.
    expect(await js(`${read}  const { rows } = await client.query('UPDATE users SET credits = credits - $1 WHERE id = $2 RETURNING credits', [cost, id]);\n  if (rows[0].credits < 0) throw new Error('rollback');`)).toEqual([]);
    expect(await js("  const u = await prisma.user.findUnique({ where: { id } });\n  if (!u || cost > 100) return;\n  await prisma.user.update({ where: { id }, data: { credits: { decrement: cost } } });")).toEqual([]);
    // Only asks whether there is such a row.
    const there = ["  const u = (await pool.query('SELECT credits FROM users WHERE id = $1', [id])).rows[0];\n  if (!u) throw new Error('unknown');", "  const u = await prisma.user.findUnique({ where: { id }, select: { credits: true } });\n  if (!u || cost > 100) return;", "  if (!(await userById(id))) throw new Error('unknown');"];
    for (const check of there) expect([check, await js(`${check}\n${step}`, { 'lib/users.ts': "export const userById = (id: string) => prisma.user.findUnique({ where: { id }, select: { credits: true } });\n" }, "import { userById } from './users';\n")]).toEqual([check, []]);
    // Checked once for a quick answer, and again behind the lock.
    expect(await js(`${read}  await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]);\n  const { rows } = await client.query('SELECT credits FROM users WHERE id = $1', [id]);\n  if (rows[0].credits < cost) throw new Error('no');\n${step}`)).toEqual([]);
    expect(await js('  const post = await prisma.post.findUnique({ where: { id } });\n  if (post.views > 1000) await celebrate(post);\n  await prisma.post.update({ where: { id }, data: { uses: { increment: 1 } } });')).toEqual([]);
    expect(await run({ 'models.py': 'class Coupon(models.Model):\n    uses_left = models.PositiveIntegerField()\n', 'app.py': 'def redeem(code):\n    coupon = Coupon.objects.get(code=code)\n    if coupon.uses_left < 1:\n        raise Full()\n    Coupon.objects.filter(pk=coupon.pk).update(uses_left=F("uses_left") - 1)\n' })).toEqual([]);
  });
});

describe('double-spend: read and written in different places', () => {
  it('follows a read through a helper in another file', async () => {
    const helper = { 'lib/funds.ts': "export async function fundsOf(id: string) {\n  const row = await db.selectFrom('users').select('credits').where('id', '=', id).executeTakeFirstOrThrow();\n  return row.credits;\n}\n" };
    const head = "import { fundsOf } from './funds';\n";
    expect(await js('  const have = await fundsOf(id);\n  if (have < cost) throw new Error("no");\n  await db.update(users).set({ credits: have - cost }).where(eq(users.id, id));', helper, head)).toEqual(['lib/a.ts:5 high']);
    expect(await js('  if ((await fundsOf(id)) < cost) throw new Error("no");\n  await db.update(users).set({ credits: sql`${users.credits} - ${cost}` }).where(eq(users.id, id));', helper, head)).toEqual(['lib/a.ts:4 high']);
    const py = { 'funds.py': 'def left_for(conn, uid):\n    return conn.execute("SELECT balance FROM accounts WHERE id = ?", (uid,)).fetchone()[0]\n' };
    expect(await run({ ...py, 'app.py': 'from funds import left_for\n\ndef spend(conn, uid, cost):\n    have = left_for(conn, uid)\n    if have < cost:\n        raise Empty()\n    conn.execute("UPDATE accounts SET balance = ? WHERE id = ?", (have - cost, uid))\n' })).toEqual(['app.py:7 high']);
    // Worked out from something else, not from the old number.
    expect(await js('  const total = await priceOf(id);\n  await prisma.invoice.update({ where: { id }, data: { balance: total - cost } });', { 'lib/price.ts': 'export async function priceOf(id: string) {\n  return (await prisma.invoice.findUnique({ where: { id } })).total;\n}\n' }, "import { priceOf } from './price';\n")).toEqual([]);
  });

  it('follows the new number into the helper that writes it', async () => {
    const helper = { 'lib/store.ts': 'export async function setCredits(id: string, credits: number) {\n  await prisma.user.update({ where: { id }, data: { credits } });\n}\n' };
    const head = "import { setCredits } from './store';\n";
    expect(await js(`${read}  await setCredits(id, u.credits - cost);`, helper, head)).toEqual(['lib/a.ts:5 high']);
    expect(await js('  await setCredits(id, cost);', helper, head)).toEqual([]);
    expect(await run({ 'store.py': 'def save_balance(db, uid, balance):\n    db.execute("UPDATE accounts SET balance = ? WHERE id = ?", (balance, uid))\n', 'app.py': 'from store import save_balance\n\ndef spend(db, uid, cost):\n    account = db.get(Account, uid)\n    if account.balance < cost:\n        raise Empty()\n    save_balance(db, uid, account.balance - cost)\n' })).toEqual(['app.py:7 high']);
  });

  it('finds a check in the caller and a step without one in the helper', async () => {
    const helper = (where = '') => ({ 'lib/store.ts': `export async function takeCredits(id: string, cost: number) {\n  await pool.query('UPDATE users SET credits = credits - $1 WHERE id = $2${where}', [cost, id]);\n}\n` });
    const head = "import { takeCredits } from './store';\n";
    expect(await js(`${read}  await takeCredits(id, cost);`, helper(), head)).toEqual(['lib/store.ts:2 high']);
    expect(await js(`${read}  await takeCredits(id, cost);`, helper(' AND credits >= $1'), head)).toEqual([]);
    expect(await js('  await takeCredits(id, cost);', helper(), head)).toEqual([]);
  });

  it('sees that a lock comes too late for a number that was read before it', async () => {
    expect(await js(`${read}  await db.runTransaction(async (t) => {\n    t.update(ref, { credits: u.credits - cost });\n  });`)).toEqual(['lib/a.ts:5 high']);
    expect(await js("  const { rows } = await pool.query('SELECT balance FROM accounts WHERE id = $1', [id]);\n  if (rows[0].balance < cost) return;\n  const client = await pool.connect();\n  await client.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [id]);\n  await client.query('UPDATE accounts SET balance = $1 WHERE id = $2', [rows[0].balance - cost, id]);")).toEqual(['lib/a.ts:6 high']);
    expect(await run({ 'app.py': 'def spend(uid, cost):\n    account = Account.objects.get(pk=uid)\n    if account.balance < cost:\n        raise Empty()\n    with cache.lock(f"account:{uid}"):\n        account.balance -= cost\n        account.save()\n' })).toEqual(['app.py:6 high']);
    // Read again behind the lock.
    expect(await js(`${read}  await db.runTransaction(async (t) => {\n    const u = (await t.get(ref)).data();\n    if (u.credits < cost) throw new Error('no');\n    t.update(ref, { credits: u.credits - cost });\n  });`)).toEqual([]);
    expect(await run({ 'app.py': 'def spend(session, uid, cost):\n    account = session.get(Account, uid)\n    session.refresh(account, with_for_update=True)\n    if account.balance < cost:\n        raise Empty()\n    account.balance -= cost\n    session.commit()\n' })).toEqual([]);
    expect(await js("  await prisma.$transaction(async (tx) => {\n    const u = await tx.user.findUnique({ where: { id } });\n    if (u.credits < cost) throw new Error('no');\n    await tx.user.update({ where: { id }, data: { credits: { decrement: cost } } });\n  }, { isolationLevel: 'Serializable' });")).toEqual([]);
  });

  it('counts the smaller of two numbers as a check', async () => {
    expect(await js('  const card = await prisma.giftCard.findUnique({ where: { id } });\n  const used = Math.min(card.balance, cost);\n  await prisma.giftCard.update({ where: { id }, data: { balance: card.balance - used } });')).toEqual(['lib/a.ts:4 high']);
    expect(await run({ 'app.py': 'def use(session, code, due):\n    card = session.get(Card, code)\n    used = min(card.balance, due)\n    card.balance = card.balance - used\n    session.commit()\n' })).toEqual(['app.py:4 high']);
  });
});
