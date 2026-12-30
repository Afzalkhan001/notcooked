import { useState } from 'react';
import { Button, ScrollView, Text, TextInput } from 'react-native';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { callServer, payBill } from '../lib/api';

const PASS_PRICE_PAISE = 14900;

export default function CartScreen({ user, cart, setCart }) {
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');

  const attempt = (job) => async () => {
    try {
      setNote(await job());
    } catch (err) {
      setNote(err.message ?? err.description);
    }
  };

  const order = attempt(async () => {
    const { orderId } = await callServer('placeOrder', { ...cart, address });
    const bill = await callServer('startPayment', { orderId });
    await payBill(bill, 'Your order');
    setCart({ restaurantId: null, items: [] });
    return 'Thank you! The kitchen starts when the payment is in.';
  });

  const renew = attempt(async () => {
    const bill = await callServer('renewPass', { months: 1, pricePaise: PASS_PRICE_PAISE });
    await payBill(bill, 'Pantry Pass');
    return 'Free delivery starts when the payment is in.';
  });

  const remindMe = attempt(async () => {
    await setDoc(doc(db, 'carts', user.uid), {
      ...cart,
      status: 'open',
      updatedAt: Timestamp.now(),
      remindAt: Timestamp.fromMillis(Date.now() + 2 * 60 * 60 * 1000),
    });
    return 'We will remind you in two hours.';
  });

  return (
    <ScrollView>
      {cart.items.map((item, i) => (
        <Text key={`${item.dishId}-${i}`}>
          {item.quantity} x {item.name}
        </Text>
      ))}
      <TextInput placeholder="Delivery address" value={address} onChangeText={setAddress} />
      <Button title="Order and pay" disabled={!cart.items.length || !address} onPress={order} />
      <Button title="Remind me later" disabled={!cart.items.length} onPress={remindMe} />
      <Button title={`Pantry Pass, ₹${PASS_PRICE_PAISE / 100} a month`} onPress={renew} />
      <Text>{note}</Text>
    </ScrollView>
  );
}
