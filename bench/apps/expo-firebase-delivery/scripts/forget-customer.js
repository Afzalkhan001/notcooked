// For customers who write to us and ask to be forgotten.
//   npm run forget-customer -- <customer id>
const readline = require('node:readline/promises');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');

async function main() {
  const uid = process.argv[2];
  if (!uid) throw new Error('Give the customer id.');

  initializeApp({ credential: applicationDefault() });
  const { email } = await getAuth().getUser(uid);

  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const typed = await prompt.question(`This removes ${email} for good. Type the email address to go on: `);
  prompt.close();
  if (typed !== email) {
    console.log('That is not the same address, nothing was removed.');
    return;
  }

  const db = getFirestore();
  await db.recursiveDelete(db.collection('users').doc(uid));
  await db.recursiveDelete(db.collection('carts').doc(uid));
  await getAuth().deleteUser(uid);
  console.log('Done.');
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
