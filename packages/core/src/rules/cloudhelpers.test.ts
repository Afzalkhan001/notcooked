// Open cloud functions whose work is done by a helper, whose opening stands in another file, or whose name only sounds public.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>): Promise<string[]> => (await findings(files, ['auth-missing'])).map((f) => `${f.file}:${f.line} ${f.severity}`);

describe('auth-missing: cloud functions that leave the work to a helper', () => {
  const store =
    "import boto3\ntable = boto3.resource('dynamodb').Table('seats')\n\ndef cancel_seat(seat_id):\n    table.update_item(Key={'id': seat_id}, UpdateExpression='SET cancelled = :t')\n\ndef guests_of(event_id):\n    rows = table.query(IndexName='event')['Items']\n    return [{'guest_name': r['guest_name'], 'email': r['email']} for r in rows]\n\ndef free_seats(event_id):\n    return len(table.query(IndexName='event')['Items'])\n";
  const sam = (login: string, body: string) =>
    at({
      'template.yaml': `Resources:\n  Fn:\n    Type: AWS::Serverless::Function\n    Properties:\n      CodeUri: src/\n      Handler: seats.run\n      FunctionUrlConfig:\n        AuthType: ${login}\n`,
      'src/seats.py': `from store import cancel_seat, guests_of, free_seats\n\ndef run(event, context):\n    seat = event['pathParameters']['id']\n    ${body}\n`,
      'src/store.py': store,
    });

  it('finds changes and people in Python on AWS', async () => {
    expect(await sam('NONE', "cancel_seat(seat)\n    return {'statusCode': 204}")).toEqual(['src/seats.py:3 critical']);
    expect(await sam('NONE', "guests = guests_of(seat)\n    return {'statusCode': 200, 'body': json.dumps({'guests': guests})}")).toEqual(['src/seats.py:3 high']);
    expect(await sam('NONE', "return {'statusCode': 200, 'body': json.dumps({'free': free_seats(seat)})}")).toEqual([]);
    expect(await sam('AWS_IAM', "cancel_seat(seat)\n    return {'statusCode': 204}")).toEqual([]);
  });

  it('knows columns and tables of people in an Azure function', async () => {
    const azure = (sql: string) =>
      at({ 'package.json': '{ "dependencies": { "@azure/functions": "4.0.0" } }', 'src/functions/ward.ts': `import { app } from '@azure/functions';\napp.http('wardList', {\n  methods: ['GET'],\n  authLevel: 'anonymous',\n  handler: async (request) => {\n    const { rows } = await pool.query('${sql}');\n    return { jsonBody: rows };\n  },\n});\n` });
    expect(await azure('SELECT p.first_name, p.last_name, b.bed FROM beds b JOIN patients p ON p.id = b.patient_id')).toEqual(['src/functions/ward.ts:2 high']);
    expect(await azure('SELECT ward, count(*) AS free FROM beds GROUP BY ward')).toEqual([]);
  });
});

describe('auth-missing: Google functions that are opened one by one', () => {
  const code =
    "import functions_framework\nimport psycopg\n\n@functions_framework.http\ndef invoicePdf(request):\n    row = db.execute('SELECT customer_name, billing_address, total FROM invoices WHERE id = %s', (request.args['id'],)).fetchone()\n    return render(row)\n\n@functions_framework.http\ndef thumbs(request):\n    return render(request.args['size'])\n";
  const made = (ref: string, name: string) => `resource "google_cloudfunctions2_function" "${ref}" {\n  name = "${name}"\n  build_config {\n    entry_point = "${ref === 'invoice_pdf' ? 'invoicePdf' : 'thumbs'}"\n  }\n}\n`;
  const tf = (service: string, more = '') => at({ 'main.tf': `${made('invoice_pdf', 'invoice-pdf')}${made('thumbs', 'thumbs')}resource "google_cloud_run_service_iam_member" "open" {\n  service = ${service}\n  role = "roles/run.invoker"\n  member = "allUsers"\n}\n${more}`, 'main.py': code });

  it('reads which one the Terraform rule is for', async () => {
    // A SELECT is a read, also through `execute`, which changes data elsewhere.
    expect(await tf('google_cloudfunctions2_function.invoice_pdf.name')).toEqual(['main.py:4 high']);
    expect(await tf('"invoice-pdf"')).toEqual(['main.py:4 high']);
    expect(await tf('google_cloudfunctions2_function.thumbs.name')).toEqual([]);
    expect(await tf('google_cloud_run_v2_service.web.name', 'resource "google_cloud_run_v2_service" "web" {\n  name = "web"\n}\n')).toEqual([]);
  });

  it('reads the right that gcloud gives', async () => {
    const shell = (member: string) => at({ 'deploy.sh': `gcloud functions add-invoker-policy-binding invoicePdf --region=europe-west1 --member="${member}"\n`, 'main.py': code });
    expect(await shell('allUsers')).toEqual(['main.py:4 high']);
    expect(await shell('serviceAccount:cron@x.iam.gserviceaccount.com')).toEqual([]);
  });
});

describe('auth-missing: names that only sound public', () => {
  it('reads whole words, and lets a status be read but not changed', async () => {
    const netlify = (name: string, body: string) => at({ [`netlify/functions/${name}.js`]: `exports.handler = async (event) => {\n  ${body}\n  return { statusCode: 200 };\n};\n` });
    const update = "await pool.query('UPDATE parcels SET state = $1 WHERE id = $2', [event.body, 1]);";
    expect(await netlify('parcel-status', update)).toEqual(['netlify/functions/parcel-status.js:1 critical']);
    expect(await netlify('shipping-address', update)).toEqual(['netlify/functions/shipping-address.js:1 critical']);
    expect(await netlify('contact', "await pool.query('INSERT INTO messages (text) VALUES ($1)', [event.body]);")).toEqual([]);
    expect(await netlify('status', "const r = await pool.query('SELECT full_name FROM customers');")).toEqual([]);
  });
});
