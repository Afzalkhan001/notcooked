const mockCreate = jest.fn();

jest.mock('razorpay', () =>
  jest.fn(() => ({ orders: { create: mockCreate } })),
);

jest.mock('firebase-functions/params', () => ({
  defineSecret: (name) => ({ name, value: () => 'test' }),
}));

jest.mock('../src/shared', () => ({
  db: {},
  requireUser: (request) => request.auth.uid,
  ownOrder: jest.fn(),
}));

const { ownOrder } = require('../src/shared');
const { startPayment, tipCourier } = require('../src/payments');

const call = (fn, data) => fn.run({ auth: { uid: 'c1' }, data });

function billedFor(amount) {
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockCreate.mock.calls[0][0]).toMatchObject({ amount, currency: 'INR' });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockImplementation(async ({ amount }) => ({ id: 'bill_1', amount }));
});

test('an order is billed for the total we saved', async () => {
  ownOrder.mockResolvedValue({ ref: { id: 'o1' }, order: { status: 'new', totalPaise: 26500 } });
  await call(startPayment, { orderId: 'o1', totalPaise: 1 });
  billedFor(26500);
});

test('a paid order is not billed again', async () => {
  expect.assertions(2);
  ownOrder.mockResolvedValue({ ref: { id: 'o1' }, order: { status: 'paid', totalPaise: 26500 } });
  try {
    await call(startPayment, { orderId: 'o1' });
  } catch (err) {
    expect(err.code).toBe('failed-precondition');
    expect(mockCreate).not.toHaveBeenCalled();
  }
});

test('a tip has a lower limit', async () => {
  ownOrder.mockResolvedValue({ ref: { id: 'o1' }, order: { status: 'delivered', courierId: 'k1' } });
  await expect(call(tipCourier, { orderId: 'o1', amountPaise: 5 })).rejects.toThrow(/between 10 and 1000/);
});

test('a tip goes to the courier of the order', async () => {
  ownOrder.mockResolvedValue({ ref: { id: 'o1' }, order: { status: 'delivered', courierId: 'k1' } });
  await call(tipCourier, { orderId: 'o1', amountPaise: 3000 });
  billedFor(3000);
});
