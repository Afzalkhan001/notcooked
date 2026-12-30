import nodemailer from "nodemailer";

const transport = nodemailer.createTransport(process.env.SMTP_URL);

export async function sendResetCode(to: string, code: string) {
  await transport.sendMail({
    from: "LearnWell <hello@learnwell.example>",
    to,
    subject: "Your LearnWell reset code",
    text: `Your code is ${code}. It works for 15 minutes.`,
  });
}
