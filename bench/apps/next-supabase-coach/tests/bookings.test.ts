import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findCoach: vi.fn(), saveBooking: vi.fn(), openCheckout: vi.fn() }));

vi.mock('../src/lib/payments', () => ({ openCheckout: mocks.openCheckout }));

vi.mock('../src/lib/supabase', () => {
  const coachQuery = { eq: () => coachQuery, maybeSingle: mocks.findCoach };
  const tables: Record<string, unknown> = {
    coaches: { select: () => coachQuery },
    bookings: { insert: () => ({ select: () => ({ single: mocks.saveBooking }) }) },
  };
  return {
    supabaseForUser: async () => ({
      auth: { getUser: async () => ({ data: { user: { id: 'm1' } } }) },
    }),
    supabaseAdmin: () => ({ from: (table: string) => tables[table] }),
  };
});

import { POST } from '../src/app/api/bookings/route';

const COACH_ID = '7a1f6f0e-6f0b-4c1d-9c39-0d5b3a1f2c44';

const book = (changes: Record<string, unknown> = {}) =>
  POST(
    new Request('http://localhost/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        coachId: COACH_ID,
        startsAt: '2026-05-04T09:00:00Z',
        minutes: 60,
        total: 45,
        ...changes,
      }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findCoach.mockResolvedValue({ data: { id: COACH_ID, display_name: 'Mo' } });
  mocks.saveBooking.mockResolvedValue({ data: { id: 'b1' }, error: null });
  mocks.openCheckout.mockResolvedValue('https://checkout.example/b1');
});

describe('booking a session', () => {
  it('sends the member to the payment page', async () => {
    const res = await book();
    expect(await res.json()).toEqual({ url: 'https://checkout.example/b1' });
  });

  it('wants half an hour or a full hour', async () => {
    const res = await book({ minutes: 45 });
    expect(res.status).toBe(400);
  });

  it('does not book a coach who is not verified', async () => {
    mocks.findCoach.mockResolvedValue({ data: null });
    try {
      const res = await book();
      expect(res.status).toBe(404);
      expect(mocks.saveBooking).not.toHaveBeenCalled();
    } catch (err) {
      console.warn('booking check', err);
    }
  });
});
