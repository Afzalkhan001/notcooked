import { Router, type Request } from 'express';
import { HttpError, route } from '../lib/errors';
import { lookupLimit } from '../middleware/limits';
import { findCompanyByKey, type Company } from '../services/companies';
import { companyParcels, createParcel, parcelInput } from '../services/parcels';

export const partnerRoutes = Router();
partnerRoutes.use(lookupLimit);

// The order status box on a partner's own shop pages
partnerRoutes.get('/widget/orders', route(async (req, res) => {
  const companyId = Number(req.header('x-company-id'));
  if (!Number.isInteger(companyId)) throw new HttpError(400, 'The company number is missing');
  res.json({ orders: await companyParcels(companyId) });
}));

partnerRoutes.use(route(async (req, _res, next) => {
  const key = (req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const company = key ? await findCompanyByKey(key) : null;
  if (!company) throw new HttpError(401, 'This API key is not valid');
  req.company = company;
  next();
}));

function partnerCompany(req: Request): Company {
  if (!req.company) throw new HttpError(401, 'This API key is not valid');
  return req.company;
}

partnerRoutes.get('/parcels', route(async (req, res) => {
  res.json({ parcels: await companyParcels(partnerCompany(req).id) });
}));

partnerRoutes.post('/parcels', route(async (req, res) => {
  const company = partnerCompany(req);
  const parcel = await createParcel(company.ownerId, company.id, parcelInput.parse(req.body));
  res.status(201).json({ parcel });
}));
