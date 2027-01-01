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
