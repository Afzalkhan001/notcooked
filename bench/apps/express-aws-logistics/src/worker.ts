import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient, type Message } from '@aws-sdk/client-sqs';
import { z } from 'zod';
import { config } from './config';
import { notifyCompany } from './services/companies';
import { PARCEL_STATUSES, recordScan } from './services/parcels';

const sqs = new SQSClient({ region: config.awsRegion });
let running = true;

const scanMessage = z.object({
  trackingCode: z.string().min(1).max(40),
  status: z.enum(PARCEL_STATUSES),
  depotId: z.number().int().nullable().default(null),
  comment: z.string().max(500).nullable().default(null),
});

async function handleMessage(message: Message): Promise<void> {
  const scan = scanMessage.parse(JSON.parse(message.Body ?? '{}'));
  const parcel = await recordScan(scan);
  if (!parcel) {
    console.warn(`Scan for unknown parcel ${scan.trackingCode}`);
  } else if (parcel.company_id) {
    await notifyCompany(parcel.company_id, {
      type: 'parcel.updated',
      trackingCode: scan.trackingCode,
      status: scan.status,
    });
  }
  await sqs.send(new DeleteMessageCommand({ QueueUrl: config.eventsQueueUrl, ReceiptHandle: message.ReceiptHandle }));
}

async function main() {
  console.log('Worker is waiting for scans');
  while (running) {
    const { Messages = [] } = await sqs.send(
      new ReceiveMessageCommand({ QueueUrl: config.eventsQueueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20 }),
    );
    for (const message of Messages) {
      try {
        await handleMessage(message);
      } catch (error) {
        // The queue hands it out again, and moves it to the dead letter queue after five tries.
        console.error(`Message ${message.MessageId} failed`, error);
      }
    }
  }
}

process.on('SIGTERM', () => {
  running = false;
});

main().catch((error) => {
  console.error('Worker stopped', error);
  process.exit(1);
});
