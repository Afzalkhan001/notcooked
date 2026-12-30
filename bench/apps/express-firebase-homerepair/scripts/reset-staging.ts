import { createInterface } from "node:readline/promises";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

// Run by hand before a demo: npm run reset:staging -- homerepair-staging
const projectId = process.argv[2] ?? "";

if (!projectId.endsWith("-staging")) {
  console.error("This script only works on a project whose name ends in -staging.");
  process.exit(1);
}

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const answer = await prompt.question(`Type ${projectId} to delete all of its jobs, quotes and payments: `);
prompt.close();

if (answer.trim() !== projectId) {
  console.log("Nothing was deleted.");
  process.exit(0);
}

const firestore = getFirestore(initializeApp({ projectId }));

for (const name of ["jobs", "listings", "quotes", "payments"]) {
  await firestore.recursiveDelete(firestore.collection(name));
  console.log(`Cleared ${name}`);
}
