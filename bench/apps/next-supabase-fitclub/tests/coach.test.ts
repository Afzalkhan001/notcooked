import type OpenAI from 'openai';
import { expect, it, vi } from 'vitest';
import { CoachService, type ChatTurn } from '../lib/coach';

function fakeClient(content: string | null) {
  const create = vi.fn().mockResolvedValue({ choices: [{ message: { content } }] });
  const client = { chat: { completions: { create } } } as unknown as Pick<OpenAI, 'chat'>;
  return { client, create };
}

it('only sends the last six messages of a chat', async () => {
  const { client, create } = fakeClient('We open at 6am.');
  const history: ChatTurn[] = Array.from({ length: 10 }, (_, i) => ({ role: 'user', content: `question ${i}` }));

  await new CoachService(client).answer(history);

  const sent = create.mock.calls[0][0].messages;
  expect(sent).toHaveLength(7);
  expect(sent[1].content).toBe('question 4');
});

it('complains about an empty answer', async () => {
  const { client } = fakeClient(null);
  await expect(new CoachService(client).weekPlan('strength', 3)).rejects.toThrow('empty answer');
});
