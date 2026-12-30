// Local development helper: fills the Firestore emulator with sample data.
import { db } from "../lib/firebase.js";

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("Refusing to run: FIRESTORE_EMULATOR_HOST is not set.");
  process.exit(1);
}

const old = await db.collection("listings").get();
for (const doc of old.docs) await doc.ref.delete();

await db.collection("listings").add({ title: "Sample kettle", price: 650, sellerId: "seed-seller" });
await db.collection("config").doc("boost").set({ pricePaise: 4900 });
console.log("seeded");
