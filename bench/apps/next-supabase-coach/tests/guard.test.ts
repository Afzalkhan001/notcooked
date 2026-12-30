import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn() }));

vi.mock('../src/lib/supabase', () => ({
  supabaseForUser: async () => ({ auth: { getUser: mocks.getUser } }),
  supabaseAdmin: () => ({ rpc: mocks.rpc }),
}));

import { isCronCall, takeAiTurn, withMember } from '../src/lib/guard';

const visit = (headers: Record<string, string> = {}) =>
  new Request('http://localhost/api/test', { headers });

async function expectTurnedAway(res: Response) {
  expect(res.status).toBe(401);
  expect((await res.json()).error).toMatch(/sign in/i);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('withMember', () => {
  it('stops visitors without an account', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const handler = vi.fn();
    await expectTurnedAway(await withMember(handler)(visit()));
  });

  it('hands the member to the handler', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'm1' } } });
    const res = await withMember(async (_req, member) => Response.json({ id: member.id }))(visit());
    expect(await res.json()).toEqual({ id: 'm1' });
  });
});

describe('takeAiTurn', () => {
  it('says no when the day is used up', async () => {
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await takeAiTurn('m1')).toBe(false);
  });

  it('does not hide database trouble', () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('down') });
    return expect(takeAiTurn('m1')).rejects.toThrow('down');
  });
});

describe('isCronCall', () => {
  it('needs the secret', () => {
    vi.stubEnv('CRON_SECRET', 'tick');
    expect(isCronCall(visit({ authorization: 'Bearer tock' }))).toBe(false);
    expect(isCronCall(visit({ authorization: 'Bearer tick' }))).toBe(true);
  });

  it('stays closed when no secret is set', () => {
    vi.stubEnv('CRON_SECRET', '');
    expect(isCronCall(visit({ authorization: 'Bearer ' }))).toBe(false);
  });
});
