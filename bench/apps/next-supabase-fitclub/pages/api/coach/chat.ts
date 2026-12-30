import type { NextApiRequest, NextApiResponse } from 'next';
import { getCoach, type ChatTurn } from '../../../lib/coach';

function isTurn(value: unknown): value is ChatTurn {
  const turn = value as ChatTurn;
  return (
    (turn?.role === 'user' || turn?.role === 'assistant') &&
    typeof turn.content === 'string' &&
    turn.content.length <= 1000
  );
}

// Chat bubble on the home page
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { history } = req.body;
  if (!Array.isArray(history) || history.length === 0 || !history.every(isTurn)) {
    return res.status(400).json({ error: 'Please type a question' });
  }

  try {
    const reply = await getCoach().answer(history);
    return res.status(200).json({ reply });
  } catch (err) {
    console.error('coach chat failed', err);
    return res.status(502).json({ error: 'The coach is taking a break, please try again' });
  }
}
