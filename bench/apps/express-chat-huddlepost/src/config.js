const needed = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const optional = (name, fallback) => process.env[name] || fallback;

export const config = {
  port: Number(optional('PORT', '4000')),
  databaseUrl: needed('DATABASE_URL'),
  publicUrl: needed('PUBLIC_URL'),
  secureCookies: process.env.NODE_ENV === 'production',
  session: {
    days: Number(optional('SESSION_DAYS', '14')),
    secret: optional('SESSION_SECRET', 'huddlepost'),
  },
  razorpay: {
    keyId: needed('RAZORPAY_KEY_ID'),
    keySecret: needed('RAZORPAY_KEY_SECRET'),
    webhookSecret: needed('RAZORPAY_WEBHOOK_SECRET'),
  },
  mail: {
    url: needed('SMTP_URL'),
    from: needed('MAIL_FROM'),
  },
  metricsToken: optional('METRICS_TOKEN', null),
};
