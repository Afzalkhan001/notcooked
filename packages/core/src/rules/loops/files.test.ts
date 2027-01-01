// Functions that start for a new file and save another one where it starts them again: AWS, Google Cloud and Azure.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../../graph.js';
import { indexProject } from '../../indexer.js';
import { cleanupProjects, makeProject } from '../../test-helpers.js';
import { selfTrigger } from '../loops.js';

afterAll(cleanupProjects);

const run = async (files: Record<string, string>) => {
  const root = makeProject({ 'package.json': '{ "name": "a" }', 'requirements.txt': 'boto3\nfunctions-framework\nazure-functions\n', ...files });
  await indexProject(root);
  const graph = await ProjectGraph.load(root);
  return selfTrigger.run({ graph, setting: {} } as unknown as Parameters<typeof selfTrigger.run>[0]).map((f) => `${f.file}:${f.line}`).sort();
};
/** The marked line, or nothing. */
const at = (file: string, text: string) => text.split('\n').flatMap((l, i) => (/LOOP/.test(l) ? [`${file}:${i + 1}`] : []));

describe('self-trigger-loop: files on AWS', () => {
  const sam = (handler: string, rules: string) => ({ 'template.yaml': `Resources:\n  Shrink:\n    Type: AWS::Serverless::Function\n    Properties:\n      Handler: ${handler}\n      Events:\n        Photo:\n          Type: S3\n          Properties:\n            Bucket: !Ref Photos\n            Events: s3:ObjectCreated:*\n            Filter:\n              S3Key:\n                Rules:\n${rules}` });
  const PREFIX = '                  - Name: prefix\n                    Value: uploads/\n';
  const SUFFIX = '                  - Name: suffix\n                    Value: .png\n';
  const python = (name: string, guard = '') => `import os
from urllib.parse import unquote_plus


def small_name(key):
    folder, name = os.path.split(key)
    stem, ext = os.path.splitext(name)
    return ${name}


def store(bucket, key, body):
    s3.put_object(Bucket=bucket, Key=key, Body=body)  # LOOP


def lambda_handler(event, context):
    for record in event["Records"]:
        bucket = record["s3"]["bucket"]["name"]
        key = unquote_plus(record["s3"]["object"]["key"])
${guard}        store(bucket, small_name(key), shrink(bucket, key))
`;

  it('works out the new name through helpers, and compares it with the filter', async () => {
    const loop = async (name: string, rules = PREFIX, guard = '') => {
      const text = python(name, guard);
      return [name, guard, await run({ 'shrink.py': text, ...sam('shrink.lambda_handler', rules) })];
    };
    const hit = ['shrink.py:12'];
    for (const name of ['f"{folder}/{stem}-small{ext}"', 'os.path.join(folder, "small", name)', 'folder + "/small-" + name', '"{}/{}-small{}".format(folder, stem, ext)']) expect(await loop(name)).toEqual([name, '', hit]);
    expect(await loop('f"small/{name}"', SUFFIX)).toEqual(['f"small/{name}"', '', hit]);
    // A check that the result passes as well ends nothing.
    const picture = '        if not key.lower().endswith((".png", ".jpg")):\n            continue\n';
    expect(await loop('f"{folder}/small-{name}"', PREFIX, picture)).toEqual(['f"{folder}/small-{name}"', picture, hit]);

    for (const name of ['f"small/{name}"', 'key.replace("uploads/", "small/")', 'os.path.join("small", stem + ext)']) expect(await loop(name)).toEqual([name, '', []]);
    expect(await loop('f"{folder}/{stem}.webp"', SUFFIX)).toEqual(['f"{folder}/{stem}.webp"', '', []]);
    for (const guard of ['        if "small-" in key:\n            continue\n', '        if os.path.basename(key).startswith("small-"):\n            continue\n', '        if is_done(key):\n            continue\n']) expect(await loop('f"{folder}/small-{name}"', PREFIX, guard)).toEqual(['f"{folder}/small-{name}"', guard, []]);
  });

  const js = (name: string, more = '') => `const { nameFor } = require('./names');
${more}exports.handler = async (event) => {
  await Promise.all(event.Records.map(async ({ s3: { bucket, object } }) => {
    const photo = await client.getObject({ Bucket: bucket.name, Key: object.key }).promise();
    if (!photo.Body) return;
    const target = { Bucket: bucket.name, Key: ${name} };
    await client.putObject({ ...target, Body: await shrink(photo.Body) }).promise(); // LOOP
  }));
};
`;
  const names = { 'src/names.js': "const path = require('path');\nfunction nameFor(key) {\n  const { dir, name, ext } = path.parse(key);\n  return `${dir}/${name}@2x${ext}`;\n}\nmodule.exports = { nameFor };\n" };

  it('reads nested patterns, spread objects and names from another file', async () => {
    const text = js('nameFor(object.key)');
    expect(await run({ 'src/shrink.js': text, ...names, ...sam('src/shrink.handler', PREFIX) })).toEqual(at('src/shrink.js', text));
    expect(await run({ 'src/shrink.js': js('`small/${nameFor(object.key)}`'), ...names, ...sam('src/shrink.handler', PREFIX) })).toEqual([]);
    expect(await run({ 'src/shrink.js': js("nameFor(object.key).replace(/^uploads\\//, 'small/')"), ...names, ...sam('src/shrink.handler', PREFIX) })).toEqual([]);
  });

  it('keeps functions with the same handler name apart by their folder', async () => {
    const handler = (key: string) => `exports.handler = async (event) => {\n  const { bucket, object } = event.Records[0].s3;\n  await s3.send(new PutObjectCommand({ Bucket: bucket.name, Key: ${key}, Body: await make(object) }));\n};\n`;
    const tf = (name: string, prefix: string) => `data "archive_file" "${name}" {\n  type = "zip"\n  source_dir = "\${path.module}/../lambdas/${name}"\n  output_path = "${name}.zip"\n}\nresource "aws_lambda_function" "${name}" {\n  handler = "index.handler"\n  filename = data.archive_file.${name}.output_path\n}\nresource "aws_s3_bucket_notification" "${name}" {\n  bucket = aws_s3_bucket.photos.id\n  lambda_function {\n    lambda_function_arn = aws_lambda_function.${name}.arn\n    events = ["s3:ObjectCreated:*"]\n    filter_prefix = "${prefix}"\n  }\n}\n`;
    const files = (key: string) => ({ 'infra/main.tf': tf('shrink', 'raw/') + tf('index', 'small/'), 'lambdas/shrink/index.js': handler(key), 'lambdas/index/index.js': 'exports.handler = async (event) => save(event.Records[0].s3.object.key);\n' });
    expect(await run(files('`small/${object.key.split("/").pop()}`'))).toEqual([]);
    expect(await run(files('`raw/small/${object.key.split("/").pop()}`'))).toEqual(['lambdas/shrink/index.js:3']);
  });
});

describe('self-trigger-loop: files on AWS, started by CDK', () => {
  const cdk = (filter = '') => ({ 'lib/stack.ts': `import * as s3 from 'aws-cdk-lib/aws-s3';\nimport * as s3n from 'aws-cdk-lib/aws-s3-notifications';\nexport class Stack extends cdk.Stack {\n  constructor(scope: Construct, id: string) {\n    super(scope, id);\n    const reports = new s3.Bucket(this, 'Reports');\n    const convert = new lambda.Function(this, 'Convert', { handler: 'convert.main', code: lambda.Code.fromAsset('fn') });\n    reports.addEventNotification(s3.EventType.OBJECT_CREATED, new s3n.LambdaDestination(convert)${filter});\n  }\n}\n`, 'fn/convert.py': "import boto3\n\ns3 = boto3.resource('s3')\n\ndef main(event, context):\n    for record in event['Records']:\n        bucket = s3.Bucket(record['s3']['bucket']['name'])\n        key = record['s3']['object']['key']\n        bucket.put_object(Key=key.replace('.csv', '.json'), Body=rows_of(key))\n" });

  it('knows that another ending only helps when the trigger asks for one', async () => {
    expect(await run(cdk())).toEqual(['fn/convert.py:9']);
    expect(await run(cdk(", { suffix: '.csv' }"))).toEqual([]);
  });
});

describe('self-trigger-loop: files on Google Cloud', () => {
  const tf = (env = 'google_storage_bucket.photos.name') => ({ 'main.tf': `resource "google_cloudfunctions2_function" "mark" {\n  name = "mark"\n  build_config {\n    entry_point = "mark"\n  }\n  service_config {\n    environment_variables = {\n      OUT_BUCKET = ${env}\n    }\n  }\n  event_trigger {\n    event_type = "google.cloud.storage.object.v1.finalized"\n    event_filters {\n      attribute = "bucket"\n      value = google_storage_bucket.photos.name\n    }\n  }\n}\n` });
  const python = (bucket: string, name: string, guard = '') => `import os
import functions_framework
from google.cloud import storage

client = storage.Client()


@functions_framework.cloud_event
def mark(cloud_event):
    data = cloud_event.data
    if not data["contentType"].startswith("image/"):
        return
${guard}    source = client.bucket(data["bucket"]).blob(data["name"])
    picture = stamp(source.download_as_bytes())
    out = client.bucket(${bucket})
    out.blob(${name}).upload_from_string(picture, content_type="image/png")
`;

  it('finds a result that goes back into the bucket, in Python and JavaScript', async () => {
    for (const [bucket, name] of [['data["bucket"]', 'data["name"]'], ['data["bucket"]', 'f"marked/{data[\'name\']}"'], ['os.environ["OUT_BUCKET"]', 'data["name"]']]) expect([bucket, name, await run({ 'main.py': python(bucket!, name!), ...tf() })]).toEqual([bucket, name, ['main.py:16']]);
    const js = "const { Storage } = require('@google-cloud/storage');\nconst storage = new Storage();\nexports.shrink = async (file, context) => {\n  if (!/\\.(jpe?g|png)$/i.test(file.name)) return;\n  const target = storage.bucket(process.env.BUCKET).file(file.name);\n  await target.save(await shrink(target));\n};\n";
    const deploy = (bucket: string) => ({ 'deploy.sh': `gcloud functions deploy shrink --entry-point=shrink --trigger-bucket=acme-photos --set-env-vars=LEVEL=info,BUCKET=${bucket}\n` });
    expect(await run({ 'index.js': js, ...deploy('acme-photos') })).toEqual(['index.js:6']);
    expect(await run({ 'index.js': js, ...deploy('acme-small') })).toEqual([]);
  });

  it('is not fooled by a check for another folder', async () => {
    const guard = (folder: string) => `    if data["name"].startswith("${folder}/"):\n        return\n`;
    expect(await run({ 'main.py': python('data["bucket"]', 'f"done/{data[\'name\']}"', guard('processed')), ...tf() })).toEqual(['main.py:18']);
    expect(await run({ 'main.py': python('data["bucket"]', 'f"done/{data[\'name\']}"', guard('done')), ...tf() })).toEqual([]);
  });

  it('accepts another bucket, a result that is turned away, and an event that is something else', async () => {
    expect(await run({ 'main.py': python('os.environ["OUT_BUCKET"]', 'data["name"]'), ...tf('google_storage_bucket.marked.name') })).toEqual([]);
    expect(await run({ 'main.py': python('data["bucket"]', 'f"marked/{data[\'name\']}"', '    if data["name"].startswith("marked/"):\n        return\n'), ...tf() })).toEqual([]);
    expect(await run({ 'main.py': python('data["bucket"]', 'data["name"]', '    if (data.get("metadata") or {}).get("marked"):\n        return\n'), ...tf() })).toEqual([]);
    expect(await run({ 'index.js': "const { http } = require('@google-cloud/functions-framework');\nhttp('save', async (req, res) => {\n  await storage.bucket(req.body.data.bucket).file(req.body.data.name).save('x');\n  res.end();\n});\n" })).toEqual([]);
  });

  it('reads Firebase functions of both generations', async () => {
    const first = (guard: string) => `const functions = require('firebase-functions');\nconst path = require('path');\nexports.thumb = functions.storage.object().onFinalize(async (object) => {\n  const bucket = admin.storage().bucket(object.bucket);\n  const base = path.basename(object.name);\n  ${guard}\n  const destination = path.join(path.dirname(object.name), \`thumb_\${base}\`);\n  await bucket.upload('/tmp/out.jpg', { destination });\n});\n`;
    expect(await run({ 'functions/index.js': first("if (!base.endsWith('.jpg')) return null;") })).toEqual(['functions/index.js:8']);
    expect(await run({ 'functions/index.js': first("if (base.startsWith('thumb_')) return null;") })).toEqual([]);
    const second = (name: string) => `import { onObjectFinalized } from 'firebase-functions/v2/storage';\nimport { getStorage } from 'firebase-admin/storage';\nexport const text = onObjectFinalized({ bucket: 'acme-scans' }, async ({ data }) => {\n  if (!data.name.endsWith('.pdf')) return;\n  await getStorage().bucket(data.bucket).file(${name}).save(await read(data));\n});\n`;
    expect(await run({ 'functions/src/index.ts': second('`read/${data.name}`') })).toEqual(['functions/src/index.ts:5']);
    expect(await run({ 'functions/src/index.ts': second("data.name.replace(/\\.pdf$/, '.txt')") })).toEqual([]);
  });
});

describe('self-trigger-loop: files on Azure', () => {
  const js = (container: string, name: string, account = 'PHOTOS') => ({ 'src/shrink.js': `const { app } = require('@azure/functions');\nconst { BlobServiceClient } = require('@azure/storage-blob');\nconst service = BlobServiceClient.fromConnectionString(process.env.${account});\napp.storageBlob('shrink', {\n  path: 'photos/{name}',\n  connection: 'PHOTOS',\n  handler: async (blob, context) => {\n    const out = service.getContainerClient('${container}').getBlockBlobClient(${name});\n    await out.uploadData(await shrink(blob));\n  },\n});\n` });

  it('finds a result that the code itself saves in the same container', async () => {
    expect(await run(js('photos', '`small-${context.triggerMetadata.name}`'))).toEqual(['src/shrink.js:9']);
    expect(await run(js('photos', 'context.triggerMetadata.name'))).toEqual(['src/shrink.js:9']);
    expect(await run(js('photos-small', 'context.triggerMetadata.name'))).toEqual([]);
    // The same name in another storage account is another place.
    expect(await run(js('photos', 'context.triggerMetadata.name', 'ARCHIVE'))).toEqual([]);
  });

  it('reads Python functions of both models', async () => {
    const old = (name: string, path = 'photos/{name}.png') => ({ 'Shrink/function.json': `{ "scriptFile": "__init__.py", "bindings": [{ "name": "photo", "type": "blobTrigger", "direction": "in", "path": "${path}", "connection": "PHOTOS" }] }`, 'Shrink/__init__.py': `import os\nimport azure.functions as func\nfrom azure.storage.blob import BlobClient\n\ndef main(photo: func.InputStream):\n    stem = os.path.splitext(photo.name.split("/", 1)[1])[0]\n    out = BlobClient.from_connection_string(os.environ["PHOTOS"], container_name="photos", blob_name=${name})\n    out.upload_blob(shrink(photo.read()), overwrite=True)\n` });
    expect(await run(old('f"{stem}-small.png"'))).toEqual(['Shrink/__init__.py:8']);
    expect(await run(old('f"{stem}.webp"'))).toEqual([]);
    const now = (guard: string) => ({ 'function_app.py': `import azure.functions as func\nfrom azure.storage.blob import BlobServiceClient\n\napp = func.FunctionApp()\n\n@app.blob_trigger(arg_name="doc", path="letters/{name}", connection="LETTERS")\ndef stamp(doc: func.InputStream):\n    container, name = doc.name.split("/", 1)\n${guard}    service = BlobServiceClient.from_connection_string(os.environ["LETTERS"])\n    service.get_blob_client(container=container, blob="stamped/" + name).upload_blob(mark(doc.read()))\n` });
    expect(await run(now(''))).toEqual(['function_app.py:10']);
    expect(await run(now('    if name.startswith("stamped/"):\n        return\n'))).toEqual([]);
  });
});
