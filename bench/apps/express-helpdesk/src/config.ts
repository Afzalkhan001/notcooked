import path from "node:path";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT || 4000),
  databaseUrl: required("DATABASE_URL"),
  uploadDir: path.resolve(process.env.UPLOAD_DIR || "uploads"),
  helpDir: path.resolve(process.env.HELP_DIR || "help"),
  statusHosts: (process.env.STATUS_HOSTS ?? "").split(",").filter(Boolean),
  sessionDays: 14,
  mail: {
    endpoint: required("MAIL_API_URL"),
    apiKey: required("MAIL_API_KEY"),
  },
};
