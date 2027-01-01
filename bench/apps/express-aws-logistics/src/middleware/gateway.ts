import type { RequestHandler } from 'express';
import { config } from '../config';
import { hmac, safeEqual } from '../lib/crypto';
import { HttpError } from '../lib/errors';

const MAX_AGE_MS = 60_000;

export const requireGateway: RequestHandler = (req, _res, next) => {
  const sentAt = req.header('x-gateway-time') ?? '';
  const signature = req.header('x-gateway-signature') ?? '';
  const staffId = req.header('x-staff-id') ?? '';

  const expected = hmac(config.gatewaySecret, [sentAt, req.method, req.originalUrl, staffId].join('\n'));
  const fresh = Math.abs(Date.now() - Number(sentAt)) < MAX_AGE_MS;

  if (!staffId || !fresh || !safeEqual(signature, expected)) {
    next(new HttpError(401, 'Unknown caller'));
    return;
  }

  req.staffId = staffId;
  next();
};
