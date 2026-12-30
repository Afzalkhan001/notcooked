import { useEffect, useState } from 'react';
import { Button, ScrollView, Text, View } from 'react-native';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { callServer, payBill } from '../lib/api';

export default function OrdersScreen({ user }) {
  const [orders, setOrders] = useState([]);
  const [note, setNote] = useState('');

  useEffect(() => {
    const mine = query(collection(db, 'orders'), where('customerId', '==', user.uid));
    return onSnapshot(
      mine,
      (snap) => setOrders(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => setNote(err.message),
    );
  }, [user.uid]);

  const attempt = (job) => async () => {
    try {
      setNote(await job());
    } catch (err) {
      setNote(err.message ?? err.description);
    }
  };

  const track = (orderId) =>
    attempt(async () => {
      const spot = await callServer('trackOrder', { orderId });
      return spot.etaMinutes === null
        ? 'No courier on the way yet.'
        : `Your courier is ${spot.etaMinutes} minutes away.`;
    });

  const cancel = (orderId) =>
    attempt(async () => {
      const result = await callServer('cancelOrder', { orderId });
      return result.refunded ? 'Cancelled, your money is on its way back.' : 'Cancelled.';
    });

  const tip = (orderId) =>
    attempt(async () => {
      await payBill(await callServer('tipCourier', { orderId, amountPaise: 3000 }), 'Tip');
      return 'Your courier will be happy.';
    });

  return (
    <ScrollView>
      <Text>{note}</Text>
      {orders.map((order) => (
        <View key={order.id}>
          <Text>
            ₹{order.totalPaise / 100}, {order.status}
          </Text>
          <Button title="Where is it?" onPress={track(order.id)} />
          <Button title="Cancel" onPress={cancel(order.id)} />
          <Button title="Tip ₹30" onPress={tip(order.id)} />
        </View>
      ))}
    </ScrollView>
  );
}
