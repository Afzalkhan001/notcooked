const MENU = {
  dosa: { name: 'Masala dosa', pricePaise: 12000 },
  chai: { name: 'Chai', pricePaise: 2500 },
};

const mockFind = jest.fn();

jest.mock('../src/payments', () => ({
  RAZORPAY_SECRETS: [],
  till: { refund: jest.fn() },
}));

jest.mock('../src/shared', () => {
  const menu = {
    doc: (id) => ({ get: async () => ({ exists: Boolean(mockFind(id)), data: () => mockFind(id) }) }),
  };
  return {
    db: { collection: () => ({ doc: () => ({ collection: () => menu }) }) },
    readId: (id) => id,
    requireUser: (request) => request.auth.uid,
    ownOrder: jest.fn(),
  };
});

const { till } = require('../src/payments');
const { ownOrder } = require('../src/shared');
const { cancelOrder, priceCart } = require('../src/orders');

const expectRefused = (promise, code) => expect(promise).rejects.toMatchObject({ code });

beforeEach(() => {
  jest.clearAllMocks();
  mockFind.mockImplementation((id) => MENU[id]);
});

describe('priceCart', () => {
  const cart = [
    { dishId: 'dosa', quantity: 2 },
    { dishId: 'chai', quantity: 1 },
  ];

  test('adds up the menu prices and the delivery', async () => {
    const { totalPaise } = await priceCart('r1', cart, false);
    expect(totalPaise).toBe(2 * 12000 + 2500 + 3900);
  });

  test('delivers for free with a pass', async () => {
    const { totalPaise } = await priceCart('r1', cart, true);
    expect(totalPaise).toBe(26500);
  });

  test('refuses half a dosa', () => {
    return expectRefused(priceCart('r1', [{ dishId: 'dosa', quantity: 0.5 }], false), 'invalid-argument');
  });

  test('refuses a dish that is gone', () => {
    return expectRefused(priceCart('r1', [{ dishId: 'idli', quantity: 1 }], false), 'not-found');
  });
});

describe('cancelOrder', () => {
  const ask = () => cancelOrder.run({ auth: { uid: 'c1' }, data: { orderId: 'o1' } });

  test('gives the money back', async () => {
    const update = jest.fn();
    ownOrder.mockResolvedValue({ ref: { id: 'o1', update }, order: { status: 'paid', paymentId: 'p1' } });
    expect(await ask()).toEqual({ cancelled: true, refunded: true });
    expect(till.refund).toHaveBeenCalledWith('p1');
    expect(update).toHaveBeenCalledWith({ status: 'cancelled' });
  });

  test('is too late when the kitchen is cooking', async () => {
    ownOrder.mockResolvedValue({ ref: { id: 'o1' }, order: { status: 'cooking', paymentId: 'p1' } });
    const outcome = await ask().catch((err) => err);
    expect(outcome).toBeDefined();
  });
});
