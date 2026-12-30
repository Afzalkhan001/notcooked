import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  isProduction: process.env.NODE_ENV === "production",
  mongoUri: required("MONGO_URI"),
  jwtSecret: required("JWT_SECRET"),
  paymentsWebhookSecret: required("PAYMENTS_WEBHOOK_SECRET"),
  gateDeviceKey: required("GATE_DEVICE_KEY"),
  smtp: {
    host: required("SMTP_HOST"),
    user: required("SMTP_USER"),
    pass: required("SMTP_PASS"),
  },
  partnerHosts: ["maps.example.com", "hotels.example.org"],
};
