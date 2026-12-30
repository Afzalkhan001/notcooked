import nodemailer from "nodemailer";
import { config } from "../config.js";
import { ticketAttachments } from "./tickets.js";

const transport = nodemailer.createTransport({
  host: config.smtp.host,
  port: 587,
  auth: { user: config.smtp.user, pass: config.smtp.pass },
});

const from = `"Stage Door" <${config.smtp.user}>`;

export async function sendLoginCode(to: string, code: string) {
  await transport.sendMail({
    from,
    to,
    subject: "Your sign-in code",
    text: `Your code is ${code}. It expires in 10 minutes.`,
  });
}

export async function sendTickets(to: string, codes: string[]) {
  await transport.sendMail({
    from,
    to,
    subject: codes.length === 1 ? "Your ticket" : `Your ${codes.length} tickets`,
    text: "Show the attached codes at the door. See you there!",
    attachments: await ticketAttachments(codes),
  });
}
