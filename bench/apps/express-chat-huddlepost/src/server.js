import { createServer } from 'node:http';
import express from 'express';
import helmet from 'helmet';
import { sameText } from './auth.js';
import { config } from './config.js';
import { pool, query } from './db.js';
import { authRoutes } from './routes/auth.js';
import { billingRoutes } from './routes/billing.js';
import { roomRoutes } from './routes/rooms.js';
import { webhookRoutes } from './routes/webhooks.js';
import { attachSockets } from './sockets.js';

const app = express();
const server = createServer(app);

app.set('trust proxy', 1);
app.use(helmet());
app.use('/webhooks', webhookRoutes);
app.use(express.json({ limit: '50kb' }));
app.use(express.static('public'));

app.get('/internal/metrics', async (req, res) => {
  const sent = req.get('x-metrics-token') ?? '';
  if (!config.metricsToken || !sameText(sent, config.metricsToken)) return res.sendStatus(404);
  const { rows } = await query('select count(*)::int as messages from messages');
  res.json({ messages: rows[0].messages, idle: pool.idleCount });
});

app.use('/api', authRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api', roomRoutes);

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.name === 'ZodError') return res.status(400).json({ error: 'Check the form and try again.' });
  console.error(error);
  res.status(500).json({ error: 'Something went wrong.' });
});

attachSockets(server);
server.listen(config.port);
