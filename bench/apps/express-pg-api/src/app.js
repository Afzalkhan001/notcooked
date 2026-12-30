const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');

const app = express();

app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: true, credentials: true }));

app.use('/webhooks', express.raw({ type: 'application/json' }), require('./routes/webhooks'));
app.use(express.json({ limit: '200kb' }));

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

app.use('/auth', require('./routes/auth'));
app.use('/jobs', require('./routes/jobs'));
app.use('/companies', require('./routes/companies'));
app.use('/applications', require('./routes/applications'));
app.use('/billing', require('./routes/billing'));
app.use('/admin', require('./routes/admin'));
app.use('/debug', require('./routes/debug'));

if (config.env === 'development') {
  app.use('/dev', require('./routes/dev'));
}

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.name === 'ZodError') return res.status(400).json({ error: 'Invalid input', issues: err.issues });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

module.exports = app;
