import type { Firestore } from "firebase-admin/firestore";
import { HttpError } from "../errors.js";

interface Application {
  displayName: string;
  trade: string;
  city: string;
  bio: string;
  licenceNumber: string;
  visitFeeCents: number;
}

interface ProProfile {
  id: string;
  displayName: string;
  trade: string;
  city: string;
  bio: string;
  verified: boolean;
  visitFeeCents: number;
}

export class ProsService {
  constructor(private readonly db: Firestore) {}

  async search(city: string): Promise<ProProfile[]> {
    const found = await this.db.collection("pros").where("city", "==", city).limit(30).get();
    return found.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as ProProfile);
  }

  async find(proId: string): Promise<ProProfile> {
    const doc = await this.db.doc(`pros/${proId}`).get();
    if (!doc.exists) throw new HttpError(404, "Tradesperson not found");
    return { id: doc.id, ...doc.data() } as ProProfile;
  }

  async apply(uid: string, application: Application): Promise<void> {
    const { licenceNumber, ...profile } = application;
    if (!(await this.licenceIsValid(licenceNumber))) {
      throw new HttpError(422, "We could not find that licence number");
    }

    const batch = this.db.batch();
    batch.set(this.db.doc(`pros/${uid}`), { ...profile, verified: true });
    batch.set(this.db.doc(`users/${uid}`), { role: "pro" }, { merge: true });
    batch.set(this.db.doc(`licences/${uid}`), { licenceNumber, checkedAt: new Date() });
    await batch.commit();
  }

  async sendQuote(proId: string, jobId: string, totalCents: number, note: string): Promise<string> {
    const job = await this.db.doc(`jobs/${jobId}`).get();
    if (job.get("status") !== "open") throw new HttpError(404, "This job is no longer open");

    const quote = await this.db.collection("quotes").add({
      jobId,
      proId,
      customerId: job.get("customerId"),
      totalCents,
      note,
      createdAt: new Date(),
    });
    return quote.id;
  }

  private async licenceIsValid(licenceNumber: string): Promise<boolean> {
    // For now we only pretend to ask the state register, the real lookup comes once we have an account there.
    await new Promise((resolve) => setTimeout(resolve, 800));
    return /^[A-Z]{2}-\d{6}$/.test(licenceNumber);
  }
}
