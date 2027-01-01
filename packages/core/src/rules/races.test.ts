// Money spent twice by two requests at once.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { doubleSpend } from './races.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

const run = async (rule: Rule, files: Record<string, string>) => {
  const root = makeProject(files);
  await indexProject(root);
  const graph = await ProjectGraph.load(root);
  return rule.run({ graph, setting: {} } as unknown as Parameters<Rule['run']>[0]).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
};
const PKG = { 'package.json': '{ "name": "a", "dependencies": { "stripe": "1" } }' };

describe('double-spend', () => {
  const js = (body: string, file = 'lib/a.ts') => run(doubleSpend, { ...PKG, [file]: `export async function spend(id: string, cost: number) {\n${body}\n}\n` });
  const py = (text: string) => run(doubleSpend, { 'requirements.txt': 'django\nsqlalchemy\n', 'app.py': text });
  const read = '  const u = await prisma.user.findUnique({ where: { id } });\n  if (!u || u.credits < cost) throw new Error("no");\n';

  it('finds a number that is read, checked and written back', async () => {
    const hit = ['lib/a.ts:4 high'];
    for (const write of [
      'prisma.user.update({ where: { id }, data: { credits: u.credits - cost } })',
      'prisma.user.update({ where: { id }, data: { credits: { set: u.credits - cost } } })',
      'prisma.$transaction([prisma.user.update({ where: { id }, data: { credits: Math.max(0, u.credits - cost), updatedAt: new Date() } })])',
      'updateUser(id, { credits: u.credits - cost })',
      'db.update(users).set({ credits: u.credits - cost }).where(eq(users.id, id)).returning({ credits: users.credits })',
      "pool.query('UPDATE users SET credits = $1 WHERE id = $2', [u.credits - cost, id])",
      'sql`UPDATE users SET credits = ${u.credits - cost} WHERE id = ${id}`',
      'User.updateOne({ _id: id }, { $set: { credits: u.credits - cost } })',
      // "Enough is left" holds for both requests, and both write the same new number.
      'prisma.user.updateMany({ where: { id, credits: { gte: cost } }, data: { credits: u.credits - cost } })',
      "supabase.from('users').update({ credits: u.credits - cost }).eq('id', id).gte('credits', cost)",
      "pool.query('UPDATE users SET credits = $1 WHERE id = $2 AND credits >= $3', [u.credits - cost, id, cost])",
      "db.updateTable('users').set({ credits: u.credits - cost }).where('id', '=', id).execute()",
      "db.send(new PutCommand({ TableName: 'users', Item: { ...u, credits: u.credits - cost } }))",
      "db.send(new UpdateCommand({ TableName: 'users', Key: { id }, UpdateExpression: 'SET credits = :c', ExpressionAttributeValues: { ':c': u.credits - cost } }))",
    ])
      expect([write, await js(`${read}  await ${write};`)]).toEqual([write, hit]);
    expect(await js(`${read}  const left = u.credits - cost;\n  await prisma.user.update({ where: { id }, data: { credits: left } });`)).toEqual(['lib/a.ts:5 high']);
    expect(await js("  const { data } = await supabase.from('profiles').select('credits').eq('id', id).single();\n  if (data.credits <= 0) return;\n  await supabase\n    .from('profiles')\n    .update({ credits: data.credits - 1 })\n    .eq('id', id)\n    .select('credits');")).toEqual(['lib/a.ts:6 high']);
    expect(await js('  const s = await ref.get();\n  await ref.update({ stock: s.data().stock - 1 });')).toEqual(['lib/a.ts:3 medium']);
    expect(await js('  const left = await kv.get(`credits:${id}`);\n  if (left < 1) return;\n  await kv.set(`credits:${id}`, left - 1);')).toEqual(['lib/a.ts:4 high']);
    expect(await js('  const user = await User.findById(id);\n  if (user.balance < cost) return;\n  user.balance -= cost;\n  await user.save();')).toEqual(['lib/a.ts:4 high']);
    expect(await js("  const c = await prisma.coupon.findUnique({ where: { id } });\n  if (c.usedCount >= c.maxUses) return;\n  await prisma.coupon.update({ where: { id }, data: { usedCount: c.usedCount + 1 } });")).toEqual(['lib/a.ts:4 high']);
    expect(await js("  const row = await prisma.credits.findUnique({ where: { id } });\n  if (row.credits < cost) return;\n  await prisma.credits.update({ where: { id }, data: { credits: row.credits - cost } });")).toEqual(['lib/a.ts:4 high']);
    expect(await js('  const product = await prisma.product.findUnique({ where: { id } });\n  await prisma.product.update({ where: { id }, data: { quantity: product.quantity - cost } });')).toEqual(['lib/a.ts:3 medium']);
    expect(await js('  const u = await prisma.user.findUnique({ where: { id }, include: { wallet: true } });\n  if (u.wallet.balance < cost) return;\n  await prisma.user.update({ where: { id }, data: { wallet: { update: { balance: u.wallet.balance - cost } } } });')).toEqual(['lib/a.ts:4 high']);
    expect(await js("  const { data: p } = await supabase.from('profiles').select('free_messages').eq('id', id).single();\n  if (p.free_messages <= 0) return;\n  await supabase.from('profiles').update({ free_messages: p.free_messages - 1 }).eq('id', id);")).toEqual(['lib/a.ts:4 high']);
    expect(await js('  const user = await User.findById(id);\n  if (user.credits < 1) return;\n  user.credits -= 1;\n  user.save();')).toEqual(['lib/a.ts:4 high']);
    // Looked up by something from the request, which is not the same as sent with it.
    expect(await js('  const user = await User.findById(req.body.userId);\n  if (user.credits < 1) return;\n  await User.updateOne({ _id: user._id }, { credits: user.credits - 1 });')).toEqual(['lib/a.ts:4 high']);
  });

  it('finds the same in Python', async () => {
    expect(await py('def redeem(request, code):\n    coupon = Coupon.objects.get(code=code)\n    if coupon.uses_left > 0:\n        coupon.uses_left -= 1\n        coupon.save()\n')).toEqual(['app.py:4 high']);
    expect(await py('def spend(session, uid, cost):\n    user = session.get(User, uid)\n    if user.credits < cost:\n        raise ValueError()\n    user.credits = user.credits - cost\n    session.commit()\n')).toEqual(['app.py:5 high']);
    expect(await py('def spend(uid, cost):\n    row = db.execute("SELECT balance FROM users WHERE id = ?", (uid,)).fetchone()\n    if row["balance"] < cost:\n        return\n    db.execute("UPDATE users SET balance = ? WHERE id = ?", (row["balance"] - cost, uid))\n')).toEqual(['app.py:5 high']);
    expect(await py('class Account(models.Model):\n    def spend(self, cost):\n        if self.credits < cost:\n            raise ValueError()\n        self.credits -= cost\n        self.save()\n')).toEqual(['app.py:5 high']);
    expect(await py('def buy(request, pk):\n    with transaction.atomic():\n        product = Product.objects.get(pk=pk)\n        if product.stock < 1:\n            return HttpResponse(status=409)\n        product.stock -= 1\n        product.save()\n')).toEqual(['app.py:6 high']);
    expect(await py('@app.post("/redeem")\ndef redeem():\n    coupon = Coupon.query.filter_by(code=request.json["code"]).first()\n    if coupon.used_count >= coupon.max_uses:\n        return "used up"\n    coupon.used_count += 1\n    db.session.commit()\n')).toEqual(['app.py:6 high']);
    expect(await py('def sell(item_id, qty):\n    item = InventoryItem.query.get(item_id)\n    if item.quantity < qty:\n        raise ValueError()\n    item.quantity -= qty\n    db.session.commit()\n')).toEqual(['app.py:5 high']);
    expect(await py('def pay(user_id, cost):\n    user = table.get_item(Key={"id": user_id})["Item"]\n    if user["credits"] < cost:\n        raise ValueError()\n    table.update_item(\n        Key={"id": user_id},\n        UpdateExpression="SET credits = :c",\n        ExpressionAttributeValues={":c": user["credits"] - cost},\n    )\n')).toEqual(['app.py:8 high']);
  });

  it('accepts one step in the database, locks, and numbers that are not money', async () => {
    for (const ok of [
      `${read}  await prisma.user.updateMany({ where: { id, credits: { gte: cost } }, data: { credits: { decrement: cost } } });`,
      `${read}  await prisma.user.updateMany({ where: { id, credits: u.credits }, data: { credits: u.credits - cost } });`,
      `${read}  await prisma.user.update({ where: { id, version: u.version }, data: { credits: u.credits - cost } });`,
      "  await pool.query('UPDATE users SET credits = credits - $1 WHERE id = $2 AND credits >= $1', [cost, id]);",
      "  const { rows } = await pool.query('SELECT credits FROM users WHERE id = $1 FOR UPDATE', [id]);\n  await pool.query('UPDATE users SET credits = $1 WHERE id = $2', [rows[0].credits - cost, id]);",
      '  await db.runTransaction(async (t) => {\n    const s = await t.get(ref);\n    t.update(ref, { stock: s.data().stock - 1 });\n  });',
      "  await prisma.$transaction(async (tx) => {\n    const u = await tx.user.findUnique({ where: { id } });\n    await tx.user.update({ where: { id }, data: { credits: u.credits - cost } });\n  }, { isolationLevel: 'Serializable' });",
      "  const { data } = await supabase.from('profiles').select().single();\n  await supabase.from('profiles').update({ credits: data.credits - 1 }).eq('id', id).eq('credits', data.credits);",
      "  await redlock.using([id], 5000, async () => {\n    const u = await User.findById(id);\n    u.credits -= cost;\n    await u.save();\n  });",
      "  const u = db.prepare('SELECT credits FROM users WHERE id = ?').get(id);\n  db.prepare('UPDATE users SET credits = ? WHERE id = ?').run(u.credits - 1, id);",
      "  const c = await this.ctx.storage.get('credits');\n  await this.ctx.storage.put('credits', c - 1);",
      '  const item = await prisma.cartItem.findUnique({ where: { id } });\n  await prisma.cartItem.update({ where: { id }, data: { quantity: item.quantity - 1 } });',
      '  const s = await prisma.session.findUnique({ where: { id } });\n  await prisma.session.update({ where: { id }, data: { tokens: s.tokens + cost, views: s.views + 1 } });',
      '  const body = await req.json();\n  await prisma.user.update({ where: { id }, data: { credits: body.credits } });',
      '  const data = schema.parse(await req.json());\n  await prisma.user.update({ where: { id }, data: { credits: data.credits + data.bonus } });',
      "  const credits = Number(new URL(req.url).searchParams.get('credits'));\n  await prisma.user.update({ where: { id }, data: { credits: credits + 5 } });",
      '  await db.update(users).set({ credits: sql`${users.credits} - ${cost}` }).where(eq(users.id, id));',
      '  const total = sum(await linesOf(id));\n  await prisma.invoice.update({ where: { id }, data: { balance: total - cost } });',
      '  const job = await prisma.job.findUnique({ where: { id } });\n  await prisma.job.update({ where: { id }, data: { remaining: job.remaining - 1 } });',
      "  const body = await req.json();\n  const u = db.prepare('SELECT credits FROM users WHERE id = ?').get(id);\n  db.prepare('UPDATE users SET credits = ? WHERE id = ?').run(u.credits - 1, id);\n  await mail(body);",
      "  const last = await prisma.ledger.findFirst();\n  await prisma.ledger.create({ data: { balance: last.balance - cost } });",
      `${read}  await db.send(new UpdateCommand({ TableName: 'users', Key: { id }, UpdateExpression: 'SET credits = :c', ConditionExpression: 'credits = :old', ExpressionAttributeValues: { ':c': u.credits - cost, ':old': u.credits } }));`,
      `${read}  await db.send(new UpdateCommand({ TableName: 'users', Key: { id }, UpdateExpression: 'SET credits = credits - :c', ConditionExpression: 'credits >= :c', ExpressionAttributeValues: { ':c': cost } }));`,
      `${read}  await ctx.db.patch(id, { credits: u.credits - cost });`,
      `${read}  await api.post('/spend', { cost });\n  set({ credits: u.credits - cost });`,
      "  const { remaining } = await limiter.check(id);\n  if (remaining <= 0) return;\n  res.headers.set('X-RateLimit-Remaining', String(remaining - 1));",
      '  const invoice = await prisma.invoice.findUnique({ where: { id } });\n  await prisma.invoice.update({ where: { id }, data: { balance: invoice.total - invoice.paid } });',
    ])
      expect([ok, await js(ok)]).toEqual([ok, []]);
    expect(await js(`${read}  await prisma.user.update({ where: { id }, data: { credits: u.credits - cost } });`, 'scripts/fix.ts')).toEqual([]);
    expect(await run(doubleSpend, { ...PKG, 'components/Cart.tsx': "'use client';\nexport function Cart() {\n  const [item, setItem] = useState(load());\n  return <b onClick={async () => { await wait(); update({ ...item, stock: item.stock - 1 }); }} />;\n}\n" })).toEqual([]);
    expect(await py("def redeem(code):\n    coupon = Coupon.objects.select_for_update().get(code=code)\n    if coupon.uses_left > 0:\n        coupon.uses_left -= 1\n        coupon.save()\n\ndef spend(uid, cost):\n    Account.objects.filter(id=uid, credits__gte=cost).update(credits=F('credits') - cost)\n\ndef pay(session, uid, cost):\n    session.execute(update(User).where(User.id == uid, User.credits >= cost).values(credits=User.credits - cost))\n    session.commit()\n")).toEqual([]);
    // A game keeps its coins on one computer.
    expect(await py('import pygame\n\nclass Player:\n    def buy(self, cost):\n        if self.coins < cost:\n            return\n        self.coins -= cost\n        self.save()\n\ndef sell(player, item):\n    if player.coins < item.price:\n        return\n    player.coins -= item.price\n    save_game(player)\n')).toEqual([]);
    expect(await run(doubleSpend, { ...PKG, 'src/shop.js': 'export function buy(player, item) {\n  if (player.coins < item.price) return;\n  player.coins -= item.price;\n  saveGame(player);\n}\nexport class Player {\n  buy(cost) {\n    if (this.coins < cost) return;\n    this.coins -= cost;\n    this.save();\n  }\n}\n' })).toEqual([]);
    expect(await run(doubleSpend, { ...PKG, 'hooks/use-credits.ts': "export function useCredits() {\n  const { user, updateUser } = useAuth();\n  return async (n) => {\n    const res = await fetch('/api/spend', { method: 'POST' });\n    if (res.ok && user.credits >= n) updateUser({ ...user, credits: user.credits - n });\n  };\n}\n" })).toEqual([]);
  });

  it('finds a payment key that is new in every try', async () => {
    expect(await js('  return retry(() => stripe.charges.create(p, { idempotencyKey: randomUUID() }));')).toEqual(['lib/a.ts:2 high']);
    expect(await js('  for (let attempt = 0; attempt < 3; attempt++) {\n    const key = `${id}-${Date.now()}`;\n    try {\n      return await stripe.charges.create(p, { idempotencyKey: key });\n    } catch {}\n  }')).toEqual(['lib/a.ts:5 high']);
    expect(await py('@retry(stop=stop_after_attempt(3))\ndef charge(order):\n    return stripe.Charge.create(amount=order.total, idempotency_key=str(uuid.uuid4()))\n')).toEqual(['app.py:3 high']);
    expect(await js('  const key = randomUUID();\n  return retry(() => stripe.charges.create(p, { idempotencyKey: key }));')).toEqual([]);
    expect(await js('  return retry(() => stripe.charges.create(p, { idempotencyKey: `order-${id}` }));')).toEqual([]);
    expect(await js('  for (const order of orders) await stripe.charges.create(order, { idempotencyKey: randomUUID() });')).toEqual([]);
    expect(await js("  await step.run('charge', () => stripe.charges.create(p, { idempotencyKey: randomUUID() }));")).toEqual(['lib/a.ts:2 high']);
    expect(await js("  const key = await step.run('key', () => randomUUID());\n  await step.run('charge', () => stripe.charges.create(p, { idempotencyKey: key }));")).toEqual([]);
    expect(await js("  return retry(() => fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Idempotency-Key': randomUUID() } }));")).toEqual([]);
  });
});
