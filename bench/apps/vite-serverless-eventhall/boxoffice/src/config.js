import path from "node:path";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set, see .env.example`);
  return value;
}

export const config = {
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 4100),
  production: process.env.NODE_ENV === "production",
  publicUrl: required("PUBLIC_URL"),
  databaseUrl: required("DATABASE_URL"),
  databaseCa: process.env.DATABASE_CA || undefined,
  sessionSecret: process.env.SESSION_SECRET || "marlowe-front-desk-2024",
  reportDir: path.resolve(process.env.REPORT_DIR ?? "./var/reports"),
  mailQueueUrl: process.env.MAIL_QUEUE_URL || undefined,
  terminalUrl: required("TERMINAL_URL"),
  terminalKey: process.env.TERMINAL_KEY ?? "",
};
