import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

export function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export const tables = {
  events: need("EVENTS_TABLE"),
  reviews: need("REVIEWS_TABLE"),
  orders: need("ORDERS_TABLE"),
  vouchers: need("VOUCHERS_TABLE"),
  loyalty: need("LOYALTY_TABLE"),
  lookups: need("LOOKUPS_TABLE"),
  limits: need("LIMITS_TABLE"),
};

export const buckets = {
  posters: need("POSTERS_BUCKET"),
  documents: need("DOCUMENTS_BUCKET"),
  exports: need("EXPORTS_BUCKET"),
};

export const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export const s3 = new S3Client({});

const sqs = new SQSClient({});

export type MailMessage =
  | { kind: "tickets"; orderId: string }
  | { kind: "voucher"; voucherCode: string }
  | { kind: "lookup-code"; to: string; code: string }
  | { kind: "receipt"; to: string; title: string; seats: number; totalCents: number; receiptNo: string }
  | { kind: "password-reset"; to: string; link: string };

export async function queueMail(message: MailMessage): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: need("MAIL_QUEUE_URL"),
      MessageBody: JSON.stringify(message),
    }),
  );
}

export function conditionFailed(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "ConditionalCheckFailedException" || error.name === "TransactionCanceledException")
  );
}
