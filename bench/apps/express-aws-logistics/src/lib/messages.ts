import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import nodemailer from 'nodemailer';
import { config } from '../config';

const transport = nodemailer.createTransport(config.smtpUrl);
const sns = new SNSClient({ region: config.awsRegion });

interface Mail {
  to: string;
  subject: string;
  text: string;
}

export async function sendMail(mail: Mail): Promise<void> {
  await transport.sendMail({ from: config.mailFrom, ...mail });
}

export async function sendText(phone: string, text: string): Promise<void> {
  if (!config.isProduction) {
    console.log(`Text to ${phone}: ${text}`);
    return;
  }
  await sns.send(new PublishCommand({ PhoneNumber: phone, Message: text }));
}
