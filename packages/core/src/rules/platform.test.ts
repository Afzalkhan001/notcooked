import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings, NEXT_PKG, placesOf } from '../test-helpers.js';

afterAll(cleanupProjects);

const firestore = (body: string) => `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n${body}\n  }\n}\n`;

describe('firebase-open', () => {
  const scan = (files: Record<string, string>) => findings(files, ['firebase-open']);

  it('reports a database or storage that is open to everyone', async () => {
    const fs = await scan({
      'firestore.rules': firestore('    match /{document=**} {\n      allow read, write: if true;\n    }'),
      'storage.rules': `service firebase.storage {\n  match /b/{bucket}/o {\n    match /{allPaths=**} {\n      allow read, write;\n    }\n  }\n}\n`,
      'database.rules.json': `{\n  "rules": {\n    ".read": true,\n    ".write": "auth != null"\n  }\n}\n`,
    });
    expect(fs.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(['database.rules.json:3 high', 'database.rules.json:4 high', 'firestore.rules:5 critical', 'storage.rules:4 critical']);
    expect(fs.find((f) => f.file === 'firestore.rules')!.message).toBe('Anyone on the internet can read and change or delete your whole database.');
  });

  it('reports test-mode dates, personal collections and rules that only ask for any account', async () => {
    const fs = await scan({
      'firestore.rules': firestore(
        [
          '    match /{document=**} {',
          '      allow read, write: if request.time < timestamp.date(2026, 2, 1);',
          '    }',
          '    match /users/{id} {',
          '      allow read: if true;',
          '      allow write: if request.auth.uid == id;',
          '    }',
          '    match /orders/{id} {',
          '      allow read, write: if request.auth != null;',
          '    }',
        ].join('\n'),
      ),
    });
    expect(fs.map((f) => `${f.line} ${f.severity}`)).toEqual(['5 critical', '8 high', '12 high']);
  });

  it('accepts owner checks, public content that only admins change, and rules in comments', async () => {
    const fs = await scan({
      'firestore.rules': firestore(
        [
          '    function isAdmin() { return request.auth.token.admin == true; }',
          '    // allow read, write: if true;',
          '    match /posts/{id} {',
          '      allow read: if true;',
          '      allow write: if isAdmin();',
          '    }',
          '    match /users/{uid}/{rest=**} {',
          '      allow read, write: if request.auth != null && request.auth.uid == uid;',
          '    }',
          '    match /{document=**} {',
          '      allow read, write: if false;',
          '    }',
        ].join('\n'),
      ),
      'storage.rules': `service firebase.storage {\n  match /b/{bucket}/o {\n    match /public/{file=**} {\n      allow read: if true;\n    }\n  }\n}\n`,
      'database.rules.json': `{ "rules": { "users": { "$uid": { ".read": "auth.uid === $uid", ".write": "auth.uid === $uid" } }, "news": { ".read": true } } }`,
    });
    expect(fs).toEqual([]);
  });
});

describe('public-bucket', () => {
  const scan = (files: Record<string, string>) => findings({ 'package.json': NEXT_PKG, ...files }, ['public-bucket']);

  it('reports public buckets for private files, and policies that only name the bucket', async () => {
    const fs = await scan({
      'supabase/migrations/001.sql': [
        `insert into storage.buckets (id, name, public) values ('avatars', 'avatars', true), ('kyc-documents', 'kyc-documents', true);`,
        `create policy "read docs" on storage.objects for select using (bucket_id = 'kyc-documents');`,
        `create policy "upload" on storage.objects for insert with check (bucket_id = 'avatars');`,
        `create policy "manage" on storage.objects for all to authenticated using (bucket_id = 'avatars');`,
      ].join('\n'),
      'lib/setup.ts': `import { admin } from './admin';\nexport const make = () => admin.storage.createBucket('invoices', { public: true });\n`,
    });
    expect(fs.map((f) => `${f.file.split('/').pop()}:${f.line} ${f.severity}`).sort()).toEqual(['001.sql:1 high', '001.sql:2 high', '001.sql:3 high', '001.sql:4 medium', 'setup.ts:2 high']);
  });

  it('accepts public images, owner folders, and problems a later migration fixes', async () => {
    const fs = await scan({
      'supabase/migrations/001.sql': [
        `insert into storage.buckets (id, name, public) values ('avatars', 'avatars', true), ('contracts', 'contracts', true);`,
        `create policy "see avatars" on storage.objects for select using (bucket_id = 'avatars');`,
        `create policy "own" on storage.objects for insert to authenticated with check (bucket_id = 'contracts' and (storage.foldername(name))[1] = auth.uid()::text);`,
        `create policy "loose" on storage.objects for delete using (bucket_id = 'contracts');`,
      ].join('\n'),
      'supabase/migrations/002.sql': `update storage.buckets set public = false where id = 'contracts';\ndrop policy "loose" on storage.objects;\n`,
      'lib/setup.ts': `import { admin } from './admin';\nexport const make = () => admin.storage.createBucket('invoices', { public: false });\nexport const pics = () => admin.storage.createBucket('product-images', { public: true });\n`,
    });
    expect(fs).toEqual([]);
  });
});

describe('open-function', () => {
  const fn = (name: string, body: string, extra = '', params = 'p_user uuid, amount int') =>
    `create or replace function public.${name}(${params}) returns void language plpgsql security definer ${extra} as $$\nbegin\n  ${body}\nend;\n$$;\n`;
  const scan = (sql: string) => findings({ 'package.json': NEXT_PKG, 'supabase/config.toml': '', 'supabase/migrations/001.sql': sql }, ['open-function']);

  it('reports functions that change data past the policies without asking who calls', async () => {
    const fs = await scan(fn('add_credits', 'update profiles set credits = credits + amount where id = p_user;') + fn('wipe', 'delete from orders where user_id = p_user;') + fn('viewed', 'update posts set views = views + 1 where id = p_user;'));
    expect(fs.map((f) => `${f.line} ${f.severity}`)).toEqual(['1 high', '6 high', '11 medium']);
    expect(fs[0]!.message).toContain('add_credits()');
  });

  it('accepts a caller check, a revoked grant, triggers, token functions and plain functions', async () => {
    const sql = [
      fn('a', 'if auth.uid() is null then raise exception $q$no$q$; end if; update t set x = 1;'.replace(/\$q\$/g, "'")),
      fn('b', 'update t set x = 1;'),
      'revoke execute on function public.b(uuid, int) from public, anon, authenticated;',
      `create function public.handle_new_user() returns trigger language plpgsql security definer as $$ begin insert into profiles(id) values (new.id); return new; end; $$;`,
      fn('accept_invite', 'update invites set used = true where token = invite_token;', '', 'invite_token text'),
      fn('c', 'update t set x = 1;').replace('security definer', ''),
      fn('is_admin', 'perform 1 from admins where id = auth.uid();'),
      fn('d', 'perform is_admin(p_user, 1); update t set x = 1;'),
    ].join('\n');
    expect(await scan(sql)).toEqual([]);
  });
});

it('keeps the line of each finding on the statement itself', async () => {
  const fs = await findings({ 'firestore.rules': firestore('\n\n    match /{d=**} {\n      allow write: if true;\n    }') }, ['firebase-open']);
  expect(placesOf(fs)).toEqual(['firestore.rules:7']);
});

describe('rules written with functions', () => {
  const rules = firestore(
    [
      '    function signedIn() { return request.auth != null; }',
      '    function isUser(uid) { return signedIn() && request.auth.uid == uid; }',
      '    match /users/{uid} {',
      '      allow read: if signedIn();',
      "      allow create: if isUser(uid) && request.resource.data.role == 'buyer';",
      '      allow update: if isUser(uid);',
      '    }',
      '    match /orders/{id} {',
      '      allow update: if signedIn();',
      '    }',
      '    match /carts/{uid} {',
      '      allow read, write: if isUser(uid);',
      '    }',
      '    match /sellerProfiles/{uid} {',
      '      allow read: if true;',
      '    }',
    ].join('\n'),
  );

  it('looks inside the functions', async () => {
    const fs = await findings({ 'firestore.rules': rules }, ['firebase-open']);
    expect(fs.map((f) => `${f.line} ${f.severity}`)).toEqual(['12 high', '7 medium']);
  });

  it('reports a user record that holds a role and may be changed by its owner', async () => {
    const fs = await findings({ 'firestore.rules': rules }, ['self-promote']);
    expect(fs.map((f) => f.line)).toEqual([9]);
    expect(fs[0]!.message).toContain('role');
    const safe = rules.replace('allow update: if isUser(uid);', "allow update: if isUser(uid) && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['name']);");
    expect(await findings({ 'firestore.rules': safe }, ['self-promote'])).toEqual([]);
    expect(await findings({ 'firestore.rules': rules.replace(" && request.resource.data.role == 'buyer'", '') }, ['self-promote'])).toEqual([]);
  });
});

describe('buckets with files per person', () => {
  const sql = (bucket: string, isPublic: boolean, extra = '') =>
    [
      `insert into storage.buckets (id, name, public) values ('${bucket}', '${bucket}', ${isPublic});`,
      `create policy "own read" on storage.objects for select to authenticated using (bucket_id = '${bucket}' and (storage.foldername(name))[1] = auth.uid()::text);`,
      `create policy "own write" on storage.objects for insert to authenticated with check (bucket_id = '${bucket}' and (storage.foldername(name))[1] = auth.uid()::text);`,
      extra,
    ].join('\n');
  const scan = async (text: string) => (await findings({ 'package.json': NEXT_PKG, 'supabase/migrations/1.sql': text }, ['public-bucket'])).map((f) => f.line);

  it('reports one that is made public, or that every account may read', async () => {
    expect(await scan(sql('uploads', false, "update storage.buckets set public = true where id = 'uploads';"))).toEqual([4]);
    expect(await scan(sql('renders', false, "create policy \"read\" on storage.objects for select to authenticated using (bucket_id = 'renders');"))).toEqual([4]);
  });

  it('accepts private ones and files made to be shown', async () => {
    expect(await scan(sql('uploads', false))).toEqual([]);
    expect(await scan(sql('avatars', true, "create policy \"read\" on storage.objects for select using (bucket_id = 'avatars');"))).toEqual([]);
  });
});

describe('private files in other places', () => {
  it('reports an S3 bucket with private files that anyone may read', async () => {
    const setup = (name: string) => `import json, os, boto3\n\nFILES = os.environ.get("BUCKET", "${name}")\ns3 = boto3.client("s3")\n\ndef policy(bucket):\n    return json.dumps({"Statement": [{"Effect": "Allow", "Principal": "*", "Action": "s3:GetObject"}]})\n\ns3.put_bucket_policy(Bucket=FILES, Policy=policy(FILES))\n`;
    expect(placesOf(await findings({ 'requirements.txt': 'boto3\n', 'setup_storage.py': setup('clinic-patient-documents') }, ['public-bucket']))).toEqual(['setup_storage.py:9']);
    expect(await findings({ 'requirements.txt': 'boto3\n', 'setup_storage.py': setup('clinic-website-pictures') }, ['public-bucket'])).toEqual([]);
    const upload = (key: string, acl: string) => `export const save = (id, body) => s3.send(new PutObjectCommand({ Bucket: 'app', Key: \`${key}/\${id}.pdf\`, Body: body, ACL: '${acl}' }));\n`;
    expect(await findings({ 'src/a.ts': upload('invoices', 'public-read') }, ['public-bucket'])).toHaveLength(1);
    expect(await findings({ 'src/a.ts': upload('invoices', 'private'), 'src/b.ts': upload('logos', 'public-read') }, ['public-bucket'])).toEqual([]);
  });

  it('reads policies that name several buckets', async () => {
    const sql = (bucket: string) => `insert into storage.buckets (id, name, public) values ('${bucket}', '${bucket}', true);\ncreate policy "own" on storage.objects for insert to authenticated with check (bucket_id in ('avatars', '${bucket}') and (storage.foldername(name))[1] = auth.uid()::text);\n`;
    const scan = (text: string) => findings({ 'package.json': NEXT_PKG, 'supabase/migrations/1.sql': text }, ['public-bucket']);
    expect((await scan(sql('progress-photos'))).map((f) => f.line)).toEqual([1]);
    expect(await scan(sql('gallery'))).toEqual([]);
  });

  it('reports a user record whose fields are checked only when it is made', async () => {
    const rules = (update: string) => firestore(`    function isMe(uid) { return request.auth.uid == uid; }\n    match /users/{uid} {\n      allow create: if isMe(uid) && request.resource.data.keys().hasOnly(['name']);\n      allow update: if ${update};\n    }`);
    expect((await findings({ 'firestore.rules': rules('isMe(uid)') }, ['self-promote'])).map((f) => f.line)).toEqual([7]);
    expect(await findings({ 'firestore.rules': rules("isMe(uid) && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['name'])") }, ['self-promote'])).toEqual([]);
  });
});

describe('storage opened in settings and infrastructure files', () => {
  const scan = async (files: Record<string, string>) => placesOf(await findings({ 'requirements.txt': 'boto3\ndjango-storages\n', ...files }, ['public-bucket']));

  it('reads storage classes and policies in Python', async () => {
    const cls = (name: string, acl: string) => `from storages.backends.s3 import S3Storage\n\nclass ${name}(S3Storage):\n    file_overwrite = False\n    default_acl = "${acl}"\n`;
    expect(await scan({ 'app/storage.py': cls('IdentityDocumentStorage', 'public-read') })).toEqual(['app/storage.py:5']);
    expect(await scan({ 'app/storage.py': cls('AvatarStorage', 'public-read') })).toEqual([]);
    expect(await scan({ 'app/storage.py': cls('IdentityDocumentStorage', 'private') })).toEqual([]);
    const policy = (name: string, effect: string) => `def ${name}_policy(bucket):\n    return [{"Sid": "Rule", "Effect": "${effect}", "Principal": {"AWS": "*"}, "Action": ["s3:GetObject"], "Resource": f"arn:aws:s3:::{bucket}/*"}]\n`;
    expect(await scan({ 'app/buckets.py': policy('recordings', 'Allow') })).toEqual(['app/buckets.py:2']);
    expect(await scan({ 'app/buckets.py': policy('recordings', 'Deny') })).toEqual([]);
    expect(await scan({ 'app/buckets.py': policy('avatars', 'Allow') })).toEqual([]);
  });

  it('reads CloudFormation and Terraform', async () => {
    const flow = (name: string) => `Resources:\n  ${name}Policy:\n    Type: AWS::S3::BucketPolicy\n    Properties:\n      PolicyDocument:\n        Statement:\n          - { Effect: Allow, Principal: "*", Action: "s3:GetObject", Resource: !Sub "\${${name}.Arn}/*" }\n`;
    expect(await scan({ 'infra/storage.yml': flow('DocumentsBucket') })).toEqual(['infra/storage.yml:7']);
    expect(await scan({ 'infra/storage.yml': flow('WebBucket') })).toEqual([]);
    const block = (name: string) => `Resources:\n  ${name}Policy:\n    Properties:\n      PolicyDocument:\n        Statement:\n          - Effect: Allow\n            Principal: "*"\n            Action: s3:GetObject\n            Resource: !Sub "\${${name}.Arn}/*"\n`;
    expect(await scan({ 'infra/storage.yml': block('InvoiceBucket') })).toEqual(['infra/storage.yml:7']);
    const tf = (name: string) => `resource "aws_s3_bucket_acl" "${name}" {\n  bucket = aws_s3_bucket.${name}.id\n  acl    = "public-read"\n}\n`;
    expect(await scan({ 'infra/main.tf': tf('patient_documents') })).toEqual(['infra/main.tf:3']);
    expect(await scan({ 'infra/main.tf': tf('website') })).toEqual([]);
  });
});
