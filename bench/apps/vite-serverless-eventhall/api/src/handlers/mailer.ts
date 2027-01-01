import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { SendEmailCommand, SESv2Client, type Attachment } from "@aws-sdk/client-sesv2";
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { db, need, tables, type MailMessage } from "../lib/aws";
import { findOrder } from "../services/orders";
import { findVoucher, type Voucher } from "../services/vouchers";

const ses = new SESv2Client({});

interface Mail {
  to: string;
  subject: string;
  html: string;
  attachments?: Attachment[];
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const euros = (cents: number) => `€${(cents / 100).toFixed(2)}`;

const addressKey = (email: string) => `bounced:${email.toLowerCase()}`;

async function greetingCard(voucher: Voucher): Promise<Attachment[]> {
  if (!voucher.imageUrl) return [];
  const picture = await fetch(voucher.imageUrl, { signal: AbortSignal.timeout(5000) });
  if (!picture.ok) return [];
  return [
    {
      FileName: "card.jpg",
      ContentType: picture.headers.get("content-type") ?? "image/jpeg",
      RawContent: new Uint8Array(await picture.arrayBuffer()),
    },
  ];
}

async function compose(message: MailMessage): Promise<Mail | undefined> {
  switch (message.kind) {
    case "tickets": {
      const order = await findOrder(message.orderId);
      if (!order) return undefined;
      return {
        to: order.email,
        subject: `Your tickets for ${order.eventTitle}`,
        html: `<p>Hello ${escapeHtml(order.guestName)},</p>
          <p>You have ${order.seats} seats for <b>${escapeHtml(order.eventTitle)}</b>.</p>
          <p>Show this number at the door: <b>${order.orderId}</b></p>`,
      };
    }
    case "voucher": {
      const voucher = await findVoucher(message.voucherCode);
      if (!voucher) return undefined;
      return {
        to: voucher.recipientEmail,
        subject: "You have a gift voucher for Marlowe Halls",
        html: `<p>Hello ${escapeHtml(voucher.recipientName)},</p>
          <p>${escapeHtml(voucher.greeting)}</p>
          <p>Your voucher of ${euros(voucher.amountCents)}: <b>${voucher.voucherCode}</b></p>`,
        attachments: await greetingCard(voucher),
      };
    }
    case "lookup-code":
      return {
        to: message.to,
        subject: "Your code for Marlowe Halls",
        html: `<p>Your code is <b>${escapeHtml(message.code)}</b>. It works for ten minutes.</p>`,
      };
    case "receipt":
      return {
        to: message.to,
        subject: `Receipt ${message.receiptNo}`,
        html: `<p>${message.seats} x ${escapeHtml(message.title)}: ${euros(message.totalCents)}</p>`,
      };
    case "password-reset":
      return {
        to: message.to,
        subject: "New password for the box office",
        html: `<p><a href="${escapeHtml(message.link)}">Choose a new password</a></p>`,
      };
  }
}

async function deliver(message: MailMessage): Promise<void> {
  const mail = await compose(message);
  if (!mail) return;

  const bounced = await db.send(
    new GetCommand({ TableName: tables.limits, Key: { limitKey: addressKey(mail.to) } }),
  );
  if (bounced.Item) return;

  await ses.send(
    new SendEmailCommand({
      FromEmailAddress: need("MAIL_FROM"),
      ConfigurationSetName: need("MAIL_CONFIGURATION_SET"),
      Destination: { ToAddresses: [mail.to] },
      Content: {
        Simple: {
          Subject: { Data: mail.subject },
          Body: { Html: { Data: mail.html } },
          Attachments: mail.attachments,
        },
      },
    }),
  );
}

export const send = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];
  for (const record of event.Records) {
    try {
      await deliver(JSON.parse(record.body) as MailMessage);
    } catch (error) {
      console.error("This mail could not be sent", record.messageId, error);
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};

interface BounceNotice {
  eventType: string;
  bounce?: { bounceType: string; bouncedRecipients: { emailAddress: string }[] };
}

export const bounces = async (event: SQSEvent): Promise<void> => {
  const expiresAt = Math.floor(Date.now() / 1000) + 90 * 24 * 3600;
  for (const record of event.Records) {
    const notice = JSON.parse(JSON.parse(record.body).Message) as BounceNotice;
    if (notice.bounce?.bounceType !== "Permanent") continue;
    for (const { emailAddress } of notice.bounce.bouncedRecipients) {
      await db.send(
        new PutCommand({ TableName: tables.limits, Item: { limitKey: addressKey(emailAddress), expiresAt } }),
      );
    }
  }
};
