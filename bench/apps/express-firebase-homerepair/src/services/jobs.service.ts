import type { Firestore } from "firebase-admin/firestore";
import type { Messaging } from "firebase-admin/messaging";
import { HttpError } from "../errors.js";

interface NewJob {
  title: string;
  description: string;
  category: string;
  city: string;
  address: string;
  phone: string;
}

export interface Listing {
  id: string;
  title: string;
  category: string;
  city: string;
}

interface Quote {
  jobId: string;
  customerId: string;
  proId: string;
  totalCents: number;
}

export class JobsService {
  constructor(
    private readonly db: Firestore,
    private readonly messaging: Messaging,
  ) {}

  /** The address and phone number stay on the job; the public listing never gets them. */
  async create(customerId: string, input: NewJob): Promise<string> {
    const jobRef = this.db.collection("jobs").doc();
    const batch = this.db.batch();
    batch.set(jobRef, { ...input, customerId, assignedProId: null, status: "open", createdAt: new Date() });
    batch.set(this.db.doc(`listings/${jobRef.id}`), {
      title: input.title,
      category: input.category,
      city: input.city,
      createdAt: new Date(),
    });
    await batch.commit();
    await this.announce(jobRef.id, input);
    return jobRef.id;
  }

  async openListings(): Promise<Listing[]> {
    const snapshot = await this.db.collection("listings").orderBy("createdAt", "desc").limit(50).get();
    const listings: Listing[] = [];
    snapshot.forEach((doc) => {
      const { title, category, city } = doc.data();
      listings.push({ id: doc.id, title, category, city });
    });
    return listings;
  }

  async findForUser(jobId: string, uid: string) {
    const job = await this.db.doc(`jobs/${jobId}`).get();
    const people = [job.get("customerId"), job.get("assignedProId")];
    if (!job.exists || !people.includes(uid)) throw new HttpError(404, "Job not found");
    return { id: job.id, ...job.data() };
  }

  /** A job of this customer that already has a tradesperson. */
  async findAssigned(jobId: string, customerId: string): Promise<{ id: string; assignedProId: string }> {
    const job = await this.db.doc(`jobs/${jobId}`).get();
    if (job.get("customerId") !== customerId) throw new HttpError(404, "Job not found");
    const assignedProId = job.get("assignedProId");
    if (!assignedProId) throw new HttpError(409, "Accept a quote first");
    return { id: job.id, assignedProId };
  }

  async findQuote(quoteId: string, customerId: string): Promise<Quote> {
    const quote = await this.db.doc(`quotes/${quoteId}`).get();
    if (quote.get("customerId") !== customerId) throw new HttpError(404, "Quote not found");
    const job = await this.db.doc(`jobs/${quote.get("jobId")}`).get();
    if (job.get("status") !== "open") throw new HttpError(409, "This job already has a tradesperson");
    return quote.data() as Quote;
  }

  async markAssigned(jobId: string, proId: string): Promise<void> {
    const jobRef = this.db.doc(`jobs/${jobId}`);
    const job = await jobRef.get();
    if (job.get("status") !== "open") return;

    const batch = this.db.batch();
    batch.update(jobRef, { assignedProId: proId, status: "assigned" });
    batch.delete(this.db.doc(`listings/${jobId}`));
    await batch.commit();

    const notices: Promise<void>[] = [];
    [proId, job.get("customerId") as string].forEach((uid) => {
      notices.push(this.notify(uid, `"${job.get("title")}" is booked`, jobId));
    });
    await Promise.all(notices);
  }

  private async announce(jobId: string, input: NewJob): Promise<void> {
    const nearby = await this.db
      .collection("pros")
      .where("trade", "==", input.category)
      .where("city", "==", input.city)
      .limit(100)
      .get();

    nearby.docs.forEach(async (pro) => {
      await this.notify(pro.id, `New job in ${input.city}: ${input.title}`, jobId);
      const device = await this.db.doc(`proDevices/${pro.id}`).get();
      if (device.get("token")) {
        await this.messaging.send({
          token: device.get("token"),
          notification: { title: "New job near you", body: input.title },
        });
      }
    });
  }

  private async notify(uid: string, text: string, jobId: string): Promise<void> {
    await this.db.collection(`notifications/${uid}/items`).add({ text, jobId, seen: false, createdAt: new Date() });
  }
}
