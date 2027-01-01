// Money spent twice by two requests at once, and functions that start themselves again.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { doubleSpend, selfTrigger } from './races.js';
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

describe('self-trigger-loop: AWS', () => {
  const handler = (key: string, bucket = 'event.Records[0].s3.bucket.name', before = '') => ({ 'src/resize.js': `exports.handler = async (event) => {\n  const key = decodeURIComponent(event.Records[0].s3.object.key);\n${before}  await s3.send(new PutObjectCommand({ Bucket: ${bucket}, Key: ${key}, Body: out }));\n};\n` });
  const tf = (filter = '', out = 'aws_s3_bucket.uploads.id') => ({ 'main.tf': `resource "aws_lambda_function" "resize" {\n  handler = "resize.handler"\n  environment {\n    variables = {\n      OUT_BUCKET = ${out}\n    }\n  }\n}\nresource "aws_s3_bucket_notification" "n" {\n  bucket = aws_s3_bucket.uploads.id\n  lambda_function {\n    lambda_function_arn = aws_lambda_function.resize.arn\n    events = ["s3:ObjectCreated:*"]\n    ${filter}\n  }\n}\n` });
  const at = (...files: Array<Record<string, string>>) => run(selfTrigger, Object.assign({}, PKG, ...files));

  const rules = (rule: string) => ({ 'serverless.yml': `service: a\nfunctions:\n  resize:\n    handler: src/resize.handler\n    events:\n      - s3:\n          bucket: uploads\n          rules:\n            - ${rule}\n` });
  const table = (out: string, file: string, code: string) => run(selfTrigger, { 'template.yaml': `Resources:\n  Count:\n    Type: AWS::Serverless::Function\n    Properties:\n      Handler: count.handler\n      Environment:\n        Variables:\n          TABLE: !Ref ${out}\n      Events:\n        Stream:\n          Type: DynamoDB\n          Properties:\n            Stream: !GetAtt Orders.StreamArn\n`, [file]: code });
  const stream = (guard: string, write = "db.send(new UpdateCommand({ TableName: process.env.TABLE, Key: r.dynamodb.Keys, UpdateExpression: 'SET seen = :t', ExpressionAttributeValues: { ':t': Date.now() } }))") => table('Orders', 'count.js', `exports.handler = async (event) => {\n  for (const r of event.Records) {\n    ${guard}\n    await ${write};\n  }\n};\n`);

  it('is not fooled by a check that ends nothing', async () => {
    expect(await at(handler('`thumbs/${key}`', undefined, '  if (!event.Records || event.Records.length === 0 || !key) return;\n'), tf())).toEqual(['src/resize.js:4 medium']);
    expect(await stream('if (!r.dynamodb?.NewImage) continue;')).toEqual(['count.js:4 high']);
    expect(await stream("if (r.eventName === 'REMOVE') continue;")).toEqual(['count.js:4 high']);
    expect(await stream("if (r.eventName !== 'INSERT') continue;")).toEqual([]);
    expect(await stream('if (r.dynamodb.NewImage.seen) continue;')).toEqual([]);
    expect(await stream('', 'db.put({ TableName: process.env.TABLE, Item: { ...unmarshall(r.dynamodb.NewImage), seen: Date.now() } }).promise()')).toEqual(['count.js:4 high']);
  });

  it('compares the new name with the filter', async () => {
    expect(await at(handler('`thumbs/${key}`'), rules('suffix: .jpg'))).toEqual(['src/resize.js:3 medium']);
    expect(await at(handler("`uploads/small/${key.split('/').pop()}`"), rules('prefix: uploads/'))).toEqual(['src/resize.js:3 medium']);
    expect(await at(handler("key.replace('.csv', '.json')"), rules('suffix: .csv'))).toEqual([]);
    expect(await at(handler("key.replace('incoming/', 'done/')"), rules('prefix: incoming/'))).toEqual([]);
  });

  it('reads the object style of boto3', async () => {
    expect(await run(selfTrigger, { 'serverless.yml': 'service: a\nfunctions:\n  resize:\n    handler: resize.handler\n    events:\n      - s3: uploads\n', 'resize.py': "def handler(event, context):\n    for record in event['Records']:\n        bucket = record['s3']['bucket']['name']\n        key = record['s3']['object']['key']\n        s3.Object(bucket, f'small/{key}').put(Body=shrink(key))\n" })).toEqual(['resize.py:5 medium']);
    const code = 'table = boto3.resource("dynamodb").Table(os.environ["TABLE"])\n\ndef handler(event, context):\n    for r in event["Records"]:\n        table.put_item(Item={"id": r["dynamodb"]["Keys"]["id"]["S"], "at": int(time.time())})\n';
    expect(await table('Orders', 'count.py', code)).toEqual(['count.py:5 high']);
    expect(await table('Log', 'count.py', code)).toEqual([]);
  });

  it('keeps functions with the same handler name apart', async () => {
    const cdk = { 'lib/stack.ts': "import * as lambda from 'aws-cdk-lib/aws-lambda';\nconst onOrder = new lambda.Function(this, 'OnOrder', {\n  handler: 'index.handler',\n  environment: { TABLE: orders.tableName },\n});\nonOrder.addEventSource(new DynamoEventSource(orders, { startingPosition: lambda.StartingPosition.LATEST }));\n" };
    expect(await at(cdk, { 'lambda/api/index.js': 'exports.handler = async (event) => {\n  await db.send(new PutCommand({ TableName: process.env.TABLE, Item: { ...JSON.parse(event.body), at: Date.now() } }));\n};\n' })).toEqual([]);
  });

  it('finds results that are saved where they start the function again', async () => {
    expect(await at(handler("key + '-thumb.jpg'"))).toEqual(['src/resize.js:3 medium']);
    expect(await at(handler('`${key}-thumb.jpg`'), tf('filter_prefix = "incoming/"'))).toEqual(['src/resize.js:3 medium']);
    expect(await at(handler('`thumbs/${key}`', 'process.env.OUT_BUCKET'), tf())).toEqual(['src/resize.js:3 medium']);
    expect(await at(tf())).toEqual(['main.tf:5 medium']);
    expect(await at({ 'stack.ts': "import * as s3n from 'aws-cdk-lib/aws-s3-notifications';\nconst fn = new lambda.Function(this, 'Resize', {\n  handler: 'resize.handler',\n  environment: { OUTPUT_BUCKET: uploads.bucketName },\n});\nuploads.addEventNotification(s3.EventType.OBJECT_CREATED, new s3n.LambdaDestination(fn));\n" })).toEqual(['stack.ts:4 medium']);
    expect(await at({ 'h.js': "exports.handler = async (event) => {\n  const { bucket, object } = event.Records[0].s3;\n  const head = await info(object.key);\n  if (!head.ContentType.startsWith('image/')) return;\n  await s3.putObject({ Bucket: bucket.name, Key: object.key, Body: await shrink(head) }).promise();\n};\n" })).toEqual(['h.js:5 medium']);
    expect(await at(handler('`small/${key}`', "'uploads'"), { 'serverless.yml': 'service: a\nfunctions:\n  resize:\n    handler: src/resize.handler\n    events:\n      - s3: uploads\n' })).toEqual(['src/resize.js:3 medium']);
    expect(await run(selfTrigger, { 'requirements.txt': 'boto3\n', 'app.py': "def handler(event, context):\n    for record in event['Records']:\n        bucket = record['s3']['bucket']['name']\n        key = record['s3']['object']['key']\n        s3.put_object(Bucket=bucket, Key=key, Body=shrink(key))\n" })).toEqual(['app.py:5 medium']);
    expect(await at({ 'template.yaml': 'Resources:\n  Count:\n    Type: AWS::Serverless::Function\n    Properties:\n      Handler: count.handler\n      Environment:\n        Variables:\n          TABLE: !Ref Orders\n      Events:\n        Stream:\n          Type: DynamoDB\n          Properties:\n            Stream: !GetAtt Orders.StreamArn\n', 'count.js': 'exports.handler = async (event) => {\n  for (const r of event.Records) {\n    await db.send(new UpdateCommand({ TableName: process.env.TABLE, Key: r.dynamodb.Keys, UpdateExpression: "SET seen = :t", ExpressionAttributeValues: { ":t": Date.now() } }));\n  }\n};\n' })).toEqual(['count.js:3 high']);
  });

  it('accepts other places, other folders, and a handler that stops by itself', async () => {
    expect(await at(handler('`thumbs/${key}`'), tf('filter_prefix = "incoming/"'))).toEqual([]);
    expect(await at(handler('`thumbs/${key}`', 'process.env.OUT_BUCKET'), tf('filter_prefix = var.prefix'))).toEqual([]);
    expect(await at(handler('key', 'process.env.OUT_BUCKET'), tf('', 'aws_s3_bucket.thumbs.id'))).toEqual([]);
    expect(await at(handler('`thumbs/${key}`'))).toEqual([]);
    expect(await at(handler("key + '-thumb.jpg'", undefined, "  if (key.endsWith('-thumb.jpg')) return;\n"))).toEqual([]);
    expect(await at(handler('key', "'archive'"))).toEqual([]);
    expect(await at({ 'h.js': "exports.handler = async (event) => {\n  const { bucket, object } = event.Records[0].s3;\n  await s3.send(new CopyObjectCommand({ Bucket: bucket.name, Key: object.key, MetadataDirective: 'REPLACE' }));\n};\n" })).toEqual([]);
  });

  it('notices when the brake is switched off', async () => {
    expect(await at({ 'deploy.sh': 'aws lambda put-function-recursion-config --function-name resize --recursive-loop Allow\n', 'keep.sh': 'aws lambda put-function-recursion-config --function-name resize --recursive-loop Terminate\n', 'template.yaml': 'Resources:\n  F:\n    Type: AWS::Lambda::Function\n    Properties:\n      RecursiveLoop: Allow\n' })).toEqual(['deploy.sh:1 low', 'template.yaml:5 low']);
  });
});

describe('self-trigger-loop: Google, Azure, Cloudflare and SQL', () => {
  const fire = (code: string) => run(selfTrigger, { ...PKG, 'functions/index.js': `const { onDocumentWritten, onDocumentCreated } = require('firebase-functions/v2/firestore');\nconst { onObjectFinalized } = require('firebase-functions/v2/storage');\n${code}\n` });

  it('finds Firebase functions that change what started them', async () => {
    const hit = ['functions/index.js:3 high'];
    for (const code of [
      "exports.a = onDocumentWritten('users/{id}', (e) => e.data.after.ref.update({ seenAt: Date.now() }));",
      "exports.a = onDocumentWritten('users/{id}', (e) => db.collection('users').doc(e.params.id).update({ n: FieldValue.increment(1) }));",
      "exports.a = functions.firestore.document('users/{id}').onUpdate((change) => change.after.ref.set({ at: serverTimestamp() }, { merge: true }));",
      "exports.a = onDocumentWritten('users/{id}', async (e) => { if (!e.data.after.exists) return; await e.data.after.ref.update({ seenAt: new Date() }); });",
      "exports.a = onObjectFinalized(async (e) => { await getStorage().bucket(e.data.bucket).file('thumb_' + e.data.name).save(out); });",
      "exports.a = onObjectFinalized(async (e) => { if (!e.data.contentType.startsWith('image/')) return; await getStorage().bucket(e.data.bucket).file('thumb_' + e.data.name).save(out); });",
      "exports.a = functions.database.ref('/users/{uid}').onUpdate((change) => change.after.ref.child('seen').set(Date.now()));",
      "exports.a = onObjectFinalized(async (e) => { const bucket = getStorage().bucket(e.data.bucket); await bucket.file(`thumb_${e.data.name}`).save(out); });",
    ])
      expect([code, await fire(code)]).toEqual([code, hit]);
    expect(await run(selfTrigger, { 'requirements.txt': 'firebase-functions\n', 'main.py': 'from firebase_functions import firestore_fn\n\n@firestore_fn.on_document_written(document="users/{id}")\ndef stamp(event):\n    event.data.after.reference.update({"seen": datetime.now()})\n' })).toEqual(['main.py:5 high']);
    for (const ok of [
      "exports.a = onDocumentWritten('users/{id}', (e) => e.data.after.ref.update({ processed: true }));",
      "exports.a = onDocumentCreated('users/{id}', (e) => e.data.ref.update({ createdAt: FieldValue.serverTimestamp() }));",
      "exports.a = onDocumentWritten('users/{id}', (e) => { if (e.data.before.data().name === e.data.after.data().name) return; return e.data.after.ref.update({ seenAt: Date.now() }); });",
      "exports.a = onDocumentWritten('users/{id}', (e) => db.collection('stats').doc(e.params.id).update({ n: FieldValue.increment(1) }));",
      "exports.a = onDocumentWritten('orders/{id}', (e) => log(e));\nexports.b = onDocumentWritten('users/{id}', (e) => db.collection('orders').doc(e.params.id).update({ at: Date.now() }));",
      "exports.a = onDocumentWritten('users/{id}', async (e) => { const after = e.data.after.data(); if (after.seenAt) return; await e.data.after.ref.update({ seenAt: Date.now() }); });",
      "exports.a = onObjectFinalized(async (e) => { if (e.data.name.startsWith('thumb_')) return; await getStorage().bucket(e.data.bucket).file('thumb_' + e.data.name).save(out); });",
      "exports.a = onObjectFinalized(async (e) => { await getStorage().bucket('thumbs').file(e.data.name).save(out); });",
      "exports.a = onObjectFinalized(async (e) => { if (!e.data.contentType.startsWith('video/')) return; await getStorage().bucket(e.data.bucket).file(e.data.name + '.jpg').save(frame); });",
      "exports.a = onDocumentWritten('users/{id}', async (e) => { const changed = e.data.before.data().name !== e.data.after.data().name; if (!changed) return; await e.data.after.ref.update({ seenAt: Date.now() }); });",
      "exports.a = onDocumentWritten('jobs/{id}', async (e) => { const job = e.data.after.data(); switch (job.status) { case 'new': await e.data.after.ref.update({ status: 'running', at: Date.now() }); } });",
      "exports.a = onDocumentWritten('users/{id}', async (e) => { const user = e.data.after.data(); if (!user.needsSync) return; await e.data.after.ref.update({ needsSync: false, at: Date.now() }); });",
    ])
      expect([ok, await fire(ok)]).toEqual([ok, []]);
  });

  it('finds Azure functions whose output matches their own trigger', async () => {
    const azure = (path: string) => run(selfTrigger, { ...PKG, 'src/resize.js': `app.storageBlob('resize', {\n  path: 'images/{name}',\n  return: output.storageBlob({ path: '${path}' }),\n  handler: async (blob) => shrink(blob),\n});\n` });
    expect(await azure('images/{name}-small')).toEqual(['src/resize.js:3 high']);
    expect(await azure('images-small/{name}')).toEqual([]);
    const json = (path: string) => run(selfTrigger, { 'resize/function.json': `{\n  "bindings": [\n    { "type": "blobTrigger", "direction": "in", "path": "in/{name}.png" },\n    { "type": "blob", "direction": "out", "path": "${path}" }\n  ]\n}\n` });
    expect(await json('in/small-{name}.png')).toEqual(['resize/function.json:4 high']);
    expect(await json('in/{name}.webp')).toEqual([]);
    expect(await run(selfTrigger, { 'requirements.txt': 'azure-functions\n', 'function_app.py': 'import azure.functions as func\napp = func.FunctionApp()\n\n@app.blob_trigger(arg_name="src", path="images/{name}", connection="S")\n@app.blob_output(arg_name="out", path="images/{name}-small", connection="S")\ndef resize(src, out):\n    out.set(shrink(src.read()))\n' })).toEqual(['function_app.py:5 high']);
    const cosmos = (out: string, handler = 'async (docs) => docs.map((d) => ({ ...d, at: Date.now() }))') => run(selfTrigger, { ...PKG, 'src/enrich.js': `app.cosmosDB('enrich', {\n  connection: 'DB',\n  databaseName: 'shop',\n  containerName: 'orders',\n  return: output.cosmosDB({ ${out} }),\n  handler: ${handler},\n});\n` });
    expect(await cosmos("connection: 'DB', containerName: 'orders', databaseName: 'shop'")).toEqual(['src/enrich.js:5 high']);
    expect(await cosmos("connection: 'DB', databaseName: 'shop', containerName: 'orders'", 'async (docs) => docs.filter((d) => !d.at)')).toEqual([]);
    for (const other of ["connection: 'DB', databaseName: 'shop', containerName: 'stats'", "connection: 'DB', databaseName: 'archive', containerName: 'orders'", "connection: 'BACKUP', databaseName: 'shop', containerName: 'orders'"]) expect([other, await cosmos(other)]).toEqual([other, []]);
  });

  it('finds Cloudflare alarms that never rest', async () => {
    const alarm = (code: string) => run(selfTrigger, { ...PKG, 'src/room.ts': `export class Room extends DurableObject {\n  ${code}\n}\n` });
    expect(await alarm('async alarm() {\n    await this.work();\n    await this.ctx.storage.setAlarm(Date.now());\n  }')).toEqual(['src/room.ts:4 high']);
    expect(await alarm('async onStart() {\n    await this.ctx.storage.setAlarm(Date.now() + 60_000);\n  }')).toEqual(['src/room.ts:3 medium']);
    for (const ok of [
      'async alarm() {\n    await this.work();\n    await this.ctx.storage.setAlarm(Date.now() + 60 * 60 * 1000);\n  }',
      'async alarm() {\n    this.tick();\n    if (this.players.size) await this.ctx.storage.setAlarm(Date.now() + 1000);\n  }',
      'async onStart() {\n    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 60_000);\n  }',
      'async alarm() {\n    try { await this.work(); } catch { await this.ctx.storage.setAlarm(Date.now() + 1000); }\n  }',
      'async fetch() {\n    await this.ctx.storage.setAlarm(Date.now());\n  }',
    ])
      expect([ok, await alarm(ok)]).toEqual([ok, []]);
  });

  it('finds a Postgres trigger that updates its own table', async () => {
    const sql = (trigger: string, body = '  UPDATE orders SET updated_at = now() WHERE id = NEW.id;', more = '') => run(selfTrigger, { 'db/1.sql': `CREATE FUNCTION touch() RETURNS trigger AS $$\nBEGIN\n${body}\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;\nCREATE TRIGGER t ${trigger} EXECUTE FUNCTION touch();\n`, ...(more ? { 'db/2.sql': more } : {}) });
    expect(await sql('AFTER UPDATE ON orders FOR EACH ROW')).toEqual(['db/1.sql:3 medium']);
    expect(await sql('AFTER INSERT OR UPDATE ON public.orders FOR EACH ROW')).toEqual(['db/1.sql:3 medium']);
    expect(await sql('BEFORE UPDATE ON orders FOR EACH ROW', '  NEW.updated_at = now();')).toEqual([]);
    expect(await sql('AFTER INSERT ON orders FOR EACH ROW')).toEqual([]);
    expect(await sql('AFTER UPDATE OF status ON orders FOR EACH ROW')).toEqual([]);
    expect(await sql('AFTER UPDATE ON orders FOR EACH ROW WHEN (pg_trigger_depth() = 0)')).toEqual([]);
    expect(await sql('AFTER UPDATE ON orders FOR EACH ROW', '  UPDATE customers SET seen = now() WHERE id = NEW.customer_id;')).toEqual([]);
    expect(await sql('AFTER UPDATE ON orders FOR EACH ROW', '  UPDATE orders o SET total = (SELECT sum(price) FROM items WHERE order_id = NEW.id) WHERE o.id = NEW.id;')).toEqual(['db/1.sql:3 medium']);
    // The row above it in a tree. That ends at the top.
    expect(await sql('AFTER UPDATE ON orders FOR EACH ROW', '  UPDATE orders SET touched_at = now() WHERE id = NEW.parent_id;')).toEqual([]);
    expect(await sql('AFTER UPDATE ON orders FOR EACH ROW', undefined, 'DROP TRIGGER IF EXISTS t ON orders;\n')).toEqual([]);
  });
});
