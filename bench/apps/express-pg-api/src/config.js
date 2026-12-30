function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

module.exports = {
  env: process.env.NODE_ENV || 'production',
  port: Number(process.env.PORT) || 4000,
  appUrl: required('APP_URL'),
  databaseUrl: required('DATABASE_URL'),
  smtpUrl: required('SMTP_URL'),
  stripeSecretKey: required('STRIPE_SECRET_KEY'),
  stripeWebhookSecret: required('STRIPE_WEBHOOK_SECRET'),
  atsWebhookSecret: required('ATS_WEBHOOK_SECRET'),
};
