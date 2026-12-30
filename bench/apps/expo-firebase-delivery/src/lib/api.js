import { httpsCallable } from 'firebase/functions';
import RazorpayCheckout from 'react-native-razorpay';
import { functions } from '../firebase';

/** Calls one of our cloud functions and returns its answer. */
export async function callServer(name, data = {}) {
  const result = await httpsCallable(functions, name)(data);
  return result.data;
}

/** Shows the Razorpay sheet for a bill the server just made. */
export function payBill(bill, label) {
  return RazorpayCheckout.open({
    key: process.env.EXPO_PUBLIC_RAZORPAY_KEY_ID,
    order_id: bill.billId,
    amount: bill.amount,
    currency: 'INR',
    name: 'Pantry Run',
    description: label,
  });
}

/** Asks for a catchy name for a home-made dish. */
export async function nameMyDish(ingredients) {
  const res = await fetch(`${process.env.EXPO_PUBLIC_FUNCTIONS_URL}/nameDish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ingredients }),
  });
  if (!res.ok) throw new Error('No ideas right now, try again later.');
  return (await res.json()).name;
}
