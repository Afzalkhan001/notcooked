import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import { adminRoutes } from './admin/routes';
import { errorHandler } from './lib/errors';
import { requireGateway } from './middleware/gateway';
import { requireUser } from './middleware/session';
import { accountRoutes } from './routes/account';
import { authRoutes } from './routes/auth';
import { companyRoutes } from './routes/company';
import { courierRoutes } from './routes/courier';
import { depotRoutes } from './routes/depots';
import { dispatchRoutes } from './routes/dispatch';
import { documentRoutes } from './routes/documents';
import { internalRoutes } from './routes/internal';
import { parcelRoutes } from './routes/parcels';
import { partnerRoutes } from './routes/partner';
import { publicRoutes } from './routes/public';
import { reportRoutes } from './routes/reports';
import { webhookRoutes } from './routes/webhooks';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });

  // Webhooks need the raw body, so they come before the JSON parser.
  app.use('/webhooks', webhookRoutes);

  app.use(express.json({ limit: '200kb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());

  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.use('/docs', express.static(path.join(__dirname, '..'), { index: 'README.md' }));

  app.use('/', publicRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/account', requireUser, accountRoutes);
  app.use('/api/company', requireUser, companyRoutes);
  app.use('/api/parcels', requireUser, parcelRoutes);
  app.use('/api/documents', requireUser, documentRoutes);
  app.use('/api/reports', requireUser, reportRoutes);
  app.use('/api/dispatch', requireUser, dispatchRoutes);
  app.use('/api/depots', depotRoutes);
  app.use('/api/courier', courierRoutes);
  app.use('/partner/v1', partnerRoutes);
  app.use('/internal', requireGateway, internalRoutes);
  app.use('/admin', adminRoutes);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(errorHandler);
  return app;
}
