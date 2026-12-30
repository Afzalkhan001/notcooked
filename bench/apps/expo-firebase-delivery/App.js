import { useEffect, useState } from 'react';
import { Button, SafeAreaView, Text, TextInput, View } from 'react-native';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
} from 'firebase/auth';
import { auth } from './src/firebase';
import HomeScreen from './src/screens/HomeScreen';
import CartScreen from './src/screens/CartScreen';
import OrdersScreen from './src/screens/OrdersScreen';
import HelpScreen from './src/screens/HelpScreen';

const TABS = { Home: HomeScreen, Cart: CartScreen, Orders: OrdersScreen, Help: HelpScreen };

function Welcome() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState('');

  const go = (action) => async () => {
    try {
      await action(auth, email.trim(), password);
    } catch (err) {
      setProblem(err.message);
    }
  };

  return (
    <View style={{ padding: 24, gap: 12 }}>
      <Text>Welcome to Pantry Run</Text>
      <TextInput placeholder="Email" autoCapitalize="none" value={email} onChangeText={setEmail} />
      <TextInput placeholder="Password" secureTextEntry value={password} onChangeText={setPassword} />
      <Button title="Sign in" onPress={go(signInWithEmailAndPassword)} />
      <Button title="Create account" onPress={go(createUserWithEmailAndPassword)} />
      <Text>{problem}</Text>
    </View>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [tab, setTab] = useState('Home');
  const [cart, setCart] = useState({ restaurantId: null, items: [] });

  useEffect(() => onAuthStateChanged(auth, setUser), []);

  const Screen = TABS[tab];
  return (
    <SafeAreaView style={{ flex: 1 }}>
      {user ? (
        <>
          <View style={{ flex: 1 }}>
            <Screen user={user} cart={cart} setCart={setCart} />
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-around' }}>
            {Object.keys(TABS).map((name) => (
              <Button key={name} title={name} onPress={() => setTab(name)} />
            ))}
          </View>
        </>
      ) : (
        <Welcome />
      )}
    </SafeAreaView>
  );
}
