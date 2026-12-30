// Empties the Firestore emulator between two rounds of clicking around.
const HOST = '127.0.0.1:8080';
const PROJECT = 'demo-pantry-run';

async function main() {
  const res = await fetch(
    `http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  if (!res.ok) throw new Error(`The emulator answered ${res.status}`);
  console.log('The emulator is empty again.');
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
