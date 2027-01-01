import { Router } from 'express';
import { route } from '../lib/errors';
import { currentUser } from '../middleware/session';
import { listViews, monthlyTotals, runView, saveView, viewInput } from '../services/reports';

export const reportRoutes = Router();

reportRoutes.get('/monthly', route(async (req, res) => {
  res.json({ months: await monthlyTotals(currentUser(req).id) });
}));

reportRoutes.get('/views', route(async (req, res) => {
  res.json({ views: await listViews(currentUser(req).id) });
}));

reportRoutes.post('/views', route(async (req, res) => {
  const view = await saveView(currentUser(req).id, viewInput.parse(req.body));
  res.status(201).json({ view });
}));

reportRoutes.get('/views/:id', route(async (req, res) => {
  res.json(await runView(currentUser(req).id, Number(req.params.id)));
}));
