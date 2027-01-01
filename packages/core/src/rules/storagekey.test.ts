import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, EXPRESS_PKG, findings } from '../test-helpers.js';

afterAll(cleanupProjects);
const at = async (files: Record<string, string>): Promise<string[]> => (await findings({ 'package.json': EXPRESS_PKG, ...files }, ['path-traversal'])).map((f) => `${f.file}:${f.line} ${f.severity}`);
const route = (body: string, top = '') => at({ 'src/app.ts': `import express from 'express';\nimport { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';\nimport { getSignedUrl } from '@aws-sdk/s3-request-presigner';\n${top}const app = express();\napp.post('/api/files', async (req, res) => {\n  ${body}\n});\n` });

describe('files found through the database', () => {
  it('is quiet when the name of the file was saved by the server', async () => {
    const service = (key: string) => ({
      'package.json': EXPRESS_PKG,
      'src/documents.ts': `import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';\nimport { getSignedUrl } from '@aws-sdk/s3-request-presigner';\nimport { db } from './db';\nconst s3 = new S3Client({});\nexport async function link(jobId: string, documentId: string) {\n  const doc = await db.doc(\`jobs/\${jobId}/documents/\${documentId}\`).get();\n  if (!doc.exists) throw new Error('not found');\n  return getSignedUrl(s3, new GetObjectCommand({ Bucket: 'contracts', Key: ${key} }), { expiresIn: 300 });\n}\n`,
      'src/db.ts': "import { getFirestore } from 'firebase-admin/firestore';\nexport const db = getFirestore();\n",
      'src/app.ts': "import express from 'express';\nimport { link } from './documents';\nconst app = express();\napp.get('/jobs/:id/documents/:doc', requireAuth, async (req, res) => {\n  res.json({ url: await link(req.params.id, req.params.doc) });\n});\n",
    });
    expect(await findings(service("doc.get('key')"), ['path-traversal'])).toEqual([]);
    expect(await findings(service('doc.data()!.key'), ['path-traversal'])).toEqual([]);
    expect((await findings(service('documentId'), ['path-traversal'])).map((f) => `${f.file}:${f.line}`)).toEqual(['src/app.ts:5']);
  });
});

describe('path-traversal: files in cloud storage', () => {
  it('finds keys that the visitor picks', async () => {
    expect(await route('const { key } = req.body;\n  res.json(await getSignedUrl(s3, new PutObjectCommand({ Bucket: BUCKET, Key: key })));')).toEqual(['src/app.ts:7 high']);
    expect(await route('await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: req.body.key }));')).toEqual(['src/app.ts:6 high']);
    expect(await route('const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `invoices/${req.query.id}.pdf` }));')).toEqual(['src/app.ts:6 medium']);
    expect(await route('const Key = `uploads/${req.body.filename}`;\n  res.json(await getSignedUrl(s3, new PutObjectCommand({ Bucket: BUCKET, Key })));')).toEqual(['src/app.ts:7 high']);
    expect(await route("res.json(await createPresignedPost(s3, { Bucket: BUCKET, Key: 'uploads/${filename}' }));")).toEqual(['src/app.ts:6 high']);
  });

  it('is quiet when the server decides', async () => {
    for (const body of [
      'await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: `uploads/${req.user.id}/${randomUUID()}` }));',
      'await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: `uploads/${req.user.id}/${req.body.filename}` }));',
      'await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: `uploads/${randomUUID()}-${req.body.filename}` }));',
      'const row = await db.file.findFirst({ where: { id: req.body.id, ownerId: req.user.id } });\n  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: row.key }));',
      'const { key } = req.body;\n  const row = await db.file.findFirst({ where: { key, ownerId: req.user.id } });\n  if (!row) return res.status(404).end();\n  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));',
      'const { key } = req.body;\n  if (!key.startsWith(`${req.user.id}/`)) return res.status(403).end();\n  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));',
      'const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `public/${req.query.name}` }));',
      "const { kind } = req.body;\n  if (!['terms', 'privacy'].includes(kind)) return res.status(400).end();\n  const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: kind }));",
      'await assertOwnsFile(req.user, req.body.key);\n  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: req.body.key }));',
    ]) expect([body, await route(body)]).toEqual([body, []]);
    // Every file starts with this, so it checks nothing.
    expect(await route("const { key } = req.body;\n  if (!key.startsWith('uploads/')) return res.status(403).end();\n  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));")).toEqual(['src/app.ts:8 high']);
  });

  it('follows helpers to the place where the name comes in', async () => {
    const lib = "import { GetObjectCommand } from '@aws-sdk/client-s3';\nimport { getSignedUrl } from '@aws-sdk/s3-request-presigner';\nexport async function signedLink(key: string) {\n  return getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }));\n}\n";
    const use = (arg: string) => at({ 'src/storage.ts': lib, 'src/app.ts': `import express from 'express';\nimport { signedLink } from './storage.js';\nconst app = express();\napp.get('/api/link', async (req, res) => {\n  res.json(await signedLink(${arg}));\n});\n` });
    expect(await use('req.query.key')).toEqual(['src/app.ts:5 high']);
    expect(await use('`${req.user.id}/${req.query.name}`')).toEqual([]);
    expect(await use("'terms.pdf'")).toEqual([]);
  });

  it('finds a bucket behind a name or a helper that does not say so', async () => {
    const files = (use: string) => ({
      'src/storage.ts': "import { Storage } from '@google-cloud/storage';\nconst storage = new Storage();\nexport const uploads = storage.bucket('uploads');\nexport function homework() {\n  return storage.bucket(process.env.HOMEWORK!);\n}\nexport const zip = () => new JSZip();\n",
      'src/app.ts': `import express from 'express';\nimport { homework, uploads, zip } from './storage';\nconst app = express();\napp.get('/api/file', async (req, res) => {\n  ${use}\n});\n`,
    });
    expect(await at(files("const [url] = await homework().file(String(req.query.name)).getSignedUrl({ action: 'read', expires });\n  res.redirect(url);"))).toEqual(['src/app.ts:5 high']);
    expect(await at(files('uploads.file(req.query.name).createReadStream().pipe(res);'))).toEqual(['src/app.ts:5 medium']);
    expect(await at(files('const row = await db.file.findFirst({ where: { id: req.query.id, ownerId: req.user.id } });\n  homework().file(row.name).createReadStream().pipe(res);'))).toEqual([]);
    // Asking the request for 'name' is not asking the database, also when it is known who asks.
    expect(await at(files("const user = await currentUser(req);\n  const name = req.nextUrl.searchParams.get('name');\n  res.redirect(await homework().file(name).getSignedUrl({ action: 'read', expires }));"))).toEqual(['src/app.ts:7 high']);
    expect(await at({ 'app.py': "import boto3\nfrom flask import Flask, request, redirect\napp = Flask(__name__)\ns3 = boto3.client('s3')\n\n@app.get('/file')\n@login_required\ndef file():\n    user = current_user()\n    key = request.args.get('key')\n    return redirect(s3.generate_presigned_url('get_object', Params={'Bucket': B, 'Key': key}))\n" })).toEqual(['app.py:11 high']);
    // A file inside an archive is not a file in a bucket.
    expect(await at(files("res.send(await zip().file(req.query.name).async('nodebuffer'));"))).toEqual([]);
    const py = (line: string) => at({ 'places.py': "from google.cloud import storage\n\ndef homework():\n    return storage.Client().bucket('homework')\n", 'app.py': `from flask import Flask, request, redirect\nfrom places import homework\napp = Flask(__name__)\n\n@app.get('/file')\ndef file():\n    ${line}\n` });
    expect(await py("return redirect(homework().blob(request.args['name']).generate_signed_url(expiration=300))")).toEqual(['app.py:7 high']);
    expect(await py("return redirect(homework().blob(f\"{current_user.id}/{request.args['name']}\").generate_signed_url(expiration=300))")).toEqual([]);
    const azure = (line: string) => at({ 'src/containers.ts': "import { BlobServiceClient } from '@azure/storage-blob';\nexport const papers = () => BlobServiceClient.fromConnectionString(process.env.CONN!).getContainerClient('papers');\n", 'src/app.ts': `import express from 'express';\nimport { papers } from './containers';\nconst app = express();\napp.get('/api/paper', async (req, res) => {\n  ${line}\n});\n` });
    expect(await azure("res.redirect(await papers().getBlobClient(String(req.query.name)).generateSasUrl({ permissions, expiresOn }));")).toEqual(['src/app.ts:5 high']);
  });

  it('is not put at ease by a pattern, by a neighbour or by the address of the route', async () => {
    const s3 = (check: string) => route(`const { key } = req.body;\n  ${check}\n  res.json(await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key })));`);
    expect(await s3("if (!/^[\\w/.-]+\\.pdf$/.test(key)) return res.status(400).end();")).toEqual(['src/app.ts:8 high']);
    // Nobody guesses 32 random characters: whoever has the name was given it.
    expect(await s3("if (!/^[0-9a-f]{32}\\.pdf$/.test(key)) return res.status(400).end();")).toEqual([]);
    expect(await s3("if (!isUUID(key)) return res.status(400).end();")).toEqual([]);
    expect(await s3("if (!key.startsWith(folderOf(req.user.id))) return res.status(404).end();")).toEqual([]);
    // Routes on an object whose name says nothing, so the whole file is read as one piece.
    const pages = (body: string) => at({ 'src/files.ts': `import { Hono } from 'hono';\nimport { z } from 'zod';\nimport { GetObjectCommand } from '@aws-sdk/client-s3';\nimport { getSignedUrl } from '@aws-sdk/s3-request-presigner';\nconst picture = z.object({ name: z.string().regex(/^[\\w/-]+\\.jpg$/) });\nexport const pictures = new Hono();\npictures.get('/mine/:name', wrap(async (req, res) => {\n  const row = await db.picture.findFirst({ where: { name: req.params.name, ownerId: req.user.id } });\n  res.redirect(row.url);\n}));\npictures.get('/one', wrap(async (req, res) => {\n  ${body}\n}));\n` });
    expect(await pages('const { name } = picture.parse(req.query);\n  res.redirect(await getSignedUrl(s3, new GetObjectCommand({ Bucket: B, Key: `pictures/${name}` })));')).toEqual(['src/files.ts:13 high']);
    expect(await pages('const { name } = picture.parse(req.query);\n  const mine = await db.picture.findFirst({ where: { name, ownerId: req.user.id } });\n  if (!mine) return res.status(404).end();\n  res.redirect(await getSignedUrl(s3, new GetObjectCommand({ Bucket: B, Key: `pictures/${name}` })));')).toEqual([]);
  });

  it('follows a name that a helper takes out of the request', async () => {
    const lambda = (check: string) => at({ 'src/paper.ts': `import { GetObjectCommand } from '@aws-sdk/client-s3';\nimport { getSignedUrl } from '@aws-sdk/s3-request-presigner';\nconst mine = (id: string) => \`papers/\${id}/\`;\nfunction wanted(event: Event): string {\n  const key = event.queryStringParameters?.key;\n  if (!key) throw new Error('Which one?');\n  return key;\n}\nexport const handler = async (event: Event) => {\n  const user = signedIn(event);\n  const key = wanted(event);\n  ${check}\n  return { statusCode: 302, headers: { location: await getSignedUrl(s3, new GetObjectCommand({ Bucket: B, Key: key })) } };\n};\n` });
    expect(await lambda('')).toEqual(['src/paper.ts:13 high']);
    expect(await lambda("if (!key.startsWith(mine(user.id))) throw new Error('Not yours');")).toEqual([]);
    const flask = (check: string) => at({ 'app.py': `import boto3\nfrom flask import Flask, abort, redirect, request\napp = Flask(__name__)\ns3 = boto3.client('s3')\n\ndef wanted():\n    key = request.args.get('key')\n    if not key:\n        abort(400)\n    return key\n\n@app.get('/paper')\ndef paper():\n    key = wanted()\n    ${check}\n    return redirect(s3.generate_presigned_url('get_object', Params={'Bucket': B, 'Key': key}))\n` });
    expect(await flask('log.info("paper")')).toEqual(['app.py:16 high']);
    expect(await flask("if not key.startswith(f'papers/{current_user.id}/'): abort(404)")).toEqual([]);
  });

  it('is quiet when the caller of a helper picked the name from a list', async () => {
    const files = (body: string) => ({
      'src/proofs.ts': "import { PutObjectCommand } from '@aws-sdk/client-s3';\nasync function put(key: string, body: Buffer) {\n  await s3.send(new PutObjectCommand({ Bucket: B, Key: key, Body: body }));\n}\nexport async function saveProof(parcelId: number, kind: string, photo: Buffer) {\n  const key = `proofs/${parcelId}/${kind}.jpg`;\n  await put(key, photo);\n}\n",
      'src/app.ts': `import express from 'express';\nimport { z } from 'zod';\nimport { saveProof } from './proofs';\nconst app = express();\napp.post('/api/proof/:id', async (req, res) => {\n  ${body}\n  await saveProof(Number(req.params.id), kind, req.file.buffer);\n  res.end();\n});\n`,
    });
    expect(await at(files("const { kind } = z.object({ kind: z.enum(['door', 'signature']) }).parse(req.body);"))).toEqual([]);
    expect(await at(files("const kind = req.body.kind;\n  if (!KINDS.has(kind)) return res.status(400).end();"))).toEqual([]);
    expect(await at(files('const { kind } = z.object({ kind: z.string().max(40) }).parse(req.body);'))).toEqual(['src/proofs.ts:7 high']);
  });

  it('knows Azure, Google, Supabase with the service key, and Python', async () => {
    const js = (top: string, line: string) => at({ 'src/app.ts': `import express from 'express';\n${top}\nconst app = express();\napp.post('/api/files', async (req, res) => {\n  ${line}\n  res.end();\n});\n` });
    expect(await js("import { BlobServiceClient } from '@azure/storage-blob';", 'await container.getBlockBlobClient(req.body.name).uploadData(file);')).toEqual(['src/app.ts:5 high']);
    expect(await js("import { Storage } from '@google-cloud/storage';", "const [url] = await bucket.file(req.body.path).getSignedUrl({ action: 'write', expires });")).toEqual(['src/app.ts:5 high']);
    expect(await js("const supabaseAdmin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY);", "await supabaseAdmin.storage.from('docs').remove([req.body.path]);")).toEqual(['src/app.ts:5 high']);
    // The policies of the bucket decide here.
    expect(await js("const supabase = createClient(url, process.env.SUPABASE_ANON_KEY);", "await supabase.storage.from('docs').remove([req.body.path]);")).toEqual([]);
    const py = (line: string) => at({ 'app.py': `import boto3\nfrom flask import Flask, request, jsonify\napp = Flask(__name__)\ns3 = boto3.client('s3')\n\n@app.route('/files', methods=['POST'])\ndef files():\n    ${line}\n    return jsonify(ok=True)\n` });
    expect(await py("url = s3.generate_presigned_url('put_object', Params={'Bucket': B, 'Key': request.json['filename']})")).toEqual(['app.py:8 high']);
    expect(await py("s3.delete_object(Bucket=B, Key=request.json['key'])")).toEqual(['app.py:8 high']);
    expect(await py("s3.delete_object(Bucket=B, Key=f\"{current_user.id}/{request.json['key']}\")")).toEqual([]);
  });
});
