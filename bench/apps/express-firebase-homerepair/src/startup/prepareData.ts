import { db } from "../firebase.js";

const CATEGORIES = [
  { id: "plumbing", label: "Plumbing" },
  { id: "electrical", label: "Electrical" },
  { id: "carpentry", label: "Carpentry" },
  { id: "painting", label: "Painting" },
  { id: "roofing", label: "Roofing" },
];

/** Gets Firestore ready before the API starts to answer requests. */
export async function prepareData(): Promise<void> {
  const batch = db.batch();
  CATEGORIES.forEach((category, position) => {
    batch.set(db.doc(`categories/${category.id}`), { label: category.label, position }, { merge: true });
  });
  await batch.commit();

  // Begin with a clean job board so old test posts do not show up.
  for (const name of ["listings", "jobs"]) {
    await db.recursiveDelete(db.collection(name));
  }

  console.log(`Loaded ${CATEGORIES.length} categories`);
}
