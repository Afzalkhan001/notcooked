import 'dotenv/config';

const isProduction = process.env.NODE_ENV === 'production';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function requiredInProduction(name: string, localValue: string): string {
  return isProduction ? required(name) : process.env[name] || localValue;
}

export const config = {
  isProduction,
  port: Number(process.env.PORT ?? 8080),
  publicUrl: requiredInProduction('PUBLIC_URL', 'http://localhost:8080'),

  databaseUrl: required('DATABASE_URL'),
  redisUrl: requiredInProduction('REDIS_URL', 'redis://localhost:6379'),

  sessionSecret: requiredInProduction('SESSION_SECRET', 'local-session-secret'),
  gatewaySecret: requiredInProduction('GATEWAY_SECRET', 'local-gateway-secret'),

  awsRegion: process.env.AWS_REGION ?? 'eu-west-2',
  documentsBucket: requiredInProduction('DOCUMENTS_BUCKET', 'parcelway-documents-dev'),
  webBucket: requiredInProduction('WEB_BUCKET', 'parcelway-web-dev'),
  eventsQueueUrl: requiredInProduction('EVENTS_QUEUE_URL', ''),

  smtpUrl: requiredInProduction('SMTP_URL', 'smtp://localhost:1025'),
  mailFrom: process.env.MAIL_FROM ?? 'Parcelway <hello@parcelway.example>',

  stripeSecretKey: requiredInProduction('STRIPE_SECRET_KEY', 'not-configured'),
  stripeWebhookSecret: requiredInProduction('STRIPE_WEBHOOK_SECRET', 'not-configured'),
};
