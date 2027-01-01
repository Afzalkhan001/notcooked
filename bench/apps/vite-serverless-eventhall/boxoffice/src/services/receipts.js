import { execFile } from "node:child_process";
import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { config } from "../config.js";

const PRINTERS = { foyer: "till-foyer", "side-door": "till-side" };

const sqs = new SQSClient({ region: "eu-west-1" });

/** Puts a message on the queue that the sendMail function of the API reads. */
export async function queueMail(message) {
  if (!config.mailQueueUrl) {
    console.log(`No mail queue here, skipped a ${message.kind} message`);
    return;
  }
  await sqs.send(new SendMessageCommand({ QueueUrl: config.mailQueueUrl, MessageBody: JSON.stringify(message) }));
}

function receiptText(sale) {
  return [
    "MARLOWE HALLS",
    "",
    sale.event_title,
    new Date(sale.starts_at).toLocaleString("en-IE", { timeZone: "Europe/Dublin" }),
    `${sale.seats} seats for ${sale.guest_name}`,
    `Total EUR ${(sale.total_cents / 100).toFixed(2)} (${sale.payment})`,
    "",
    `Receipt ${sale.receipt_no}`,
    "",
  ].join("\n");
}

/** A printer that is off must not stop a sale, so a failure is logged and returned as false. */
export function printReceipt(sale, station) {
  return new Promise((resolve) => {
    const title = `Receipt ${sale.receipt_no} ${sale.guest_name}`;
    const lp = execFile("lp", ["-d", PRINTERS[station], "-t", title], { timeout: 10_000 }, (error) => {
      if (error) console.error("The receipt was not printed", error.message);
      resolve(!error);
    });
    lp.stdin.on("error", () => {});
    lp.stdin.end(receiptText(sale));
  });
}
