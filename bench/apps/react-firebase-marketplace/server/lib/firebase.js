import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const app = initializeApp({ credential: applicationDefault() });

export const adminAuth = getAuth(app);
export const db = getFirestore(app);
export { FieldValue };
