import { createHmac, timingSafeEqual } from 'node:crypto';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';

const secrets = new SecretsManagerClient({});
const sqs = new SQSClient({});
const STATUSES = new Set(['at_depot', 'out_for_delivery', 'held', 'returned']);
const MAX_AGE_SECONDS = 300;

let scannerKey;

async function loadScannerKey() {
  if (!scannerKey) {
    const secret = await secrets.send(new GetSecretValueCommand({ SecretId: process.env.SCANNER_KEY_ARN }));
    scannerKey = secret.SecretString;
  }
  return scannerKey;
}

function answer(statusCode, body) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

async function isFromScanner(headers, body) {
  const sentAt = Number(headers['x-scan-time']);
  if (!(Math.abs(Date.now() / 1000 - sentAt) < MAX_AGE_SECONDS)) return false;

  const expected = createHmac('sha256', await loadScannerKey()).update(`${sentAt}.${body}`).digest();
  const received = Buffer.from(headers['x-scan-signature'] ?? '', 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function handler(event) {
  const body = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  if (!(await isFromScanner(event.headers, body))) return answer(401, { error: 'Unknown scanner' });

  const scan = JSON.parse(body);
  if (typeof scan.trackingCode !== 'string' || !STATUSES.has(scan.status)) {
    return answer(400, { error: 'This scan is not complete' });
  }

  await sqs.send(
    new SendMessageCommand({
      QueueUrl: process.env.EVENTS_QUEUE_URL,
      MessageBody: JSON.stringify({
        trackingCode: scan.trackingCode,
        status: scan.status,
        depotId: Number.isInteger(scan.depotId) ? scan.depotId : null,
        comment: typeof scan.comment === 'string' ? scan.comment.slice(0, 500) : null,
      }),
    }),
  );
  return answer(202, { accepted: true });
}
