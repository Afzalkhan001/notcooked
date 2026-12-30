import { getCoach } from '../../../lib/coach';
import { memberRoute } from '../../../lib/server';

export default memberRoute('week-plan', 5, async (req, res) => {
  const goal = String(req.body.goal ?? '').trim().slice(0, 200);
  const days = Number(req.body.days);
  if (!goal || !Number.isInteger(days) || days < 1 || days > 6) {
    return res.status(400).json({ error: 'Tell us your goal and how many days you can train' });
  }

  try {
    const plan = await getCoach().weekPlan(goal, days);
    return res.status(200).json({ plan });
  } catch (err) {
    console.error('week plan failed', err);
    return res.status(502).json({ error: 'Could not write a plan, please try again' });
  }
});
