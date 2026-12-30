import { useState } from 'react';
import { Button, ScrollView, Text, TextInput } from 'react-native';
import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { callServer, nameMyDish } from '../lib/api';

export default function HelpScreen({ user }) {
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState('');

  const attempt = (job) => async () => {
    try {
      setAnswer(await job());
    } catch (err) {
      setAnswer(err.message);
    }
  };

  const askHelper = attempt(async () => (await callServer('askHelper', { question: text })).answer);

  const suggest = attempt(async () => (await callServer('suggestMeals', { craving: text })).ideas);

  const nameDish = attempt(() => nameMyDish(text));

  const talkToPerson = attempt(async () => {
    await addDoc(collection(db, 'supportChats'), {
      customerId: user.uid,
      firstMessage: text,
      createdAt: serverTimestamp(),
    });
    return 'Somebody from the team will write back here.';
  });

  const apply = attempt(async () => {
    const { status } = await callServer('applyAsCourier', {
      vehicle: 'bicycle',
      photoPath: `courier-licences/${user.uid}/front.jpg`,
    });
    return `Your courier account is ${status}.`;
  });

  return (
    <ScrollView>
      <TextInput multiline maxLength={500} value={text} onChangeText={setText} />
      <Button title="Ask the helper" onPress={askHelper} />
      <Button title="What should I eat?" onPress={suggest} />
      <Button title="Name my own dish" onPress={nameDish} />
      <Button title="Talk to a person" onPress={talkToPerson} />
      <Button title="Ride with us" onPress={apply} />
      <Text>{answer}</Text>
    </ScrollView>
  );
}
