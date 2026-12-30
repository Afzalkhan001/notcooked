import { Resend } from "resend";
import { formatMoney } from "@/lib/money";

const resend = new Resend(process.env.RESEND_API_KEY);
const FROM = "Ledgerly <billing@ledgerly.example.com>";

type EmailLine = {
  description: string;
  quantity: number;
  unitPriceCents: number;
  taxable: boolean;
};

function summarizeLines(lines: EmailLine[], rateBps: number) {
  let net = 0;
  let taxBase = 0;
  for (const line of lines) {
    const lineTotal = Math.round(line.quantity * line.unitPriceCents);
    net += lineTotal;
    if (line.taxable) {
      taxBase += lineTotal;
    }
  }
  const taxAmount = Math.round((taxBase * rateBps) / 10_000);
  return { net, taxAmount, gross: net + taxAmount };
}

export async function sendInvoiceEmail(
  to: string,
  invoice: { number: string; payToken: string; taxRateBps: number; items: EmailLine[] },
) {
  const { net, taxAmount, gross } = summarizeLines(invoice.items, invoice.taxRateBps);
  const link = `${process.env.APP_URL}/pay/${invoice.payToken}`;

  await resend.emails.send({
    from: FROM,
    to,
    subject: `Invoice ${invoice.number} for ${formatMoney(gross)}`,
    text: [
      ...invoice.items.map((item) => `${item.quantity} x ${item.description}`),
      "",
      `Subtotal: ${formatMoney(net)}`,
      `Tax: ${formatMoney(taxAmount)}`,
      `Total: ${formatMoney(gross)}`,
      "",
      `Pay online: ${link}`,
    ].join("\n"),
  });
}

export async function sendPasswordResetEmail(to: string, token: string) {
  await resend.emails.send({
    from: FROM,
    to,
    subject: "Reset your Ledgerly password",
    text: `Use this link within 30 minutes: ${process.env.APP_URL}/login?reset=${token}`,
  });
}
