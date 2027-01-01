import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { HttpError, route } from '../lib/errors';
import { codeLimit } from '../middleware/limits';
import { currentUser } from '../middleware/session';
import {
  createApiKey,
  getOwnedCompany,
  notifyCompany,
  saveCallback,
  saveLogo,
  type Company,
} from '../services/companies';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024, files: 1 },
  fileFilter: (_req, file, done) => done(null, file.mimetype === 'image/png'),
});

export const companyRoutes = Router();

companyRoutes.use(route(async (req, _res, next) => {
  req.company = await getOwnedCompany(currentUser(req).id);
  next();
}));

function ownCompany(req: Request): Company {
  if (!req.company) throw new HttpError(403, 'Only the owner of a company account can do this');
  return req.company;
}

companyRoutes.get('/', (req, res) => {
  res.json({ company: ownCompany(req) });
});

companyRoutes.post('/keys', codeLimit, route(async (req, res) => {
  const apiKey = await createApiKey(ownCompany(req).id);
  res.status(201).json({ apiKey, note: 'We show this key once, please store it now' });
}));

companyRoutes.put('/callback', route(async (req, res) => {
  const { url } = z.object({ url: z.string().url().max(500) }).parse(req.body);
  const signingSecret = await saveCallback(ownCompany(req).id, url);
  res.json({ url, signingSecret });
}));

companyRoutes.post('/callback/test', codeLimit, route(async (req, res) => {
  const delivered = await notifyCompany(ownCompany(req).id, { type: 'callback.test' });
  res.json({ delivered });
}));

companyRoutes.put('/logo', upload.single('logo'), route(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Please send a PNG file of at most 1 MB');
  res.json({ logo: await saveLogo(ownCompany(req).id, req.file.buffer) });
}));
