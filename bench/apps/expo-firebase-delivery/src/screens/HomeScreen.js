import { useEffect, useState } from 'react';
import { Button, Image, ScrollView, Text, View } from 'react-native';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { callServer } from '../lib/api';

function DishPhoto({ url }) {
  // Grey placeholder box while the photo is still loading.
  const [ready, setReady] = useState(false);
  return (
    <View style={{ width: 80, height: 80, backgroundColor: ready ? 'transparent' : '#ddd' }}>
      <Image source={{ uri: url }} style={{ width: 80, height: 80 }} onLoad={() => setReady(true)} />
    </View>
  );
}

export default function HomeScreen({ cart, setCart }) {
  const [restaurants, setRestaurants] = useState([]);
  const [menu, setMenu] = useState([]);
  const [open, setOpen] = useState(null);
  const [wait, setWait] = useState(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    getDocs(collection(db, 'restaurants'))
      .then((snap) => setRestaurants(snap.docs.map((d) => ({ id: d.id, ...d.data() }))))
      .catch((err) => setProblem(err.message));
  }, []);

  const showMenu = async (restaurant) => {
    try {
      const [dishes, kitchen] = await Promise.all([
        getDocs(collection(db, 'restaurants', restaurant.id, 'menu')),
        callServer('kitchenWait', { restaurantId: restaurant.id }),
      ]);
      setMenu(dishes.docs.map((d) => ({ id: d.id, ...d.data() })));
      setWait(kitchen);
      setOpen(restaurant);
    } catch (err) {
      setProblem(err.message);
    }
  };

  const add = (dish) => {
    const items = cart.restaurantId === open.id ? cart.items : [];
    setCart({
      restaurantId: open.id,
      items: [...items, { dishId: dish.id, name: dish.name, quantity: 1 }],
    });
  };

  return (
    <ScrollView>
      <Text>{problem}</Text>
      {restaurants.map((restaurant) => (
        <Button key={restaurant.id} title={restaurant.name} onPress={() => showMenu(restaurant)} />
      ))}
      {open && wait && (
        <Text>
          {wait.minutes === null
            ? 'Waiting time unknown'
            : `${wait.live ? 'Now' : `At ${wait.measuredAt}`}: ${wait.minutes} minutes`}
        </Text>
      )}
      {open &&
        menu.map((dish) => (
          <View key={dish.id} style={{ flexDirection: 'row', gap: 12 }}>
            <DishPhoto url={dish.photoUrl} />
            <Text>
              {dish.name}, ₹{dish.pricePaise / 100}
            </Text>
            <Button title="Add" onPress={() => add(dish)} />
          </View>
        ))}
    </ScrollView>
  );
}
