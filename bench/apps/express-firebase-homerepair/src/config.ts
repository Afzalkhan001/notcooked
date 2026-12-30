import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  webOrigin: required("WEB_ORIGIN"),
  stripeSecretKey: required("STRIPE_SECRET_KEY"),
  stripeWebhookSecret: required("STRIPE_WEBHOOK_SECRET"),
  openAiKey: required("OPENAI_API_KEY"),
  awsRegion: required("AWS_REGION"),
  documentsBucket: required("DOCUMENTS_BUCKET"),
};
