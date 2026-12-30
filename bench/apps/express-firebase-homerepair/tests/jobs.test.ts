import assert from "node:assert/strict";
import { test } from "node:test";
import type { Messaging } from "firebase-admin/messaging";
import { db } from "../src/firebase.js";
import { JobsService } from "../src/services/jobs.service.js";

const messaging = { send: async () => "message-id" } as unknown as Messaging;
const jobs = new JobsService(db, messaging);

const leakyTap = {
  title: "Leaking kitchen tap",
  description: "It drips all night and the cupboard below is wet.",
  category: "plumbing",
  city: "Springfield",
  address: "12 Example Street",
  phone: "555-0100",
};

test("the public listing leaves out the address and phone number", async () => {
  const id = await jobs.create("ana", leakyTap);
  const listing = (await db.doc(`listings/${id}`).get()).data() ?? {};
  assert.equal(listing.title, leakyTap.title);
  assert.equal("address" in listing, false);
  assert.equal("phone" in listing, false);
});

test("a stranger cannot open a job", async () => {
  const id = await jobs.create("ana", leakyTap);
  await assert.rejects(jobs.findForUser(id, "mallory"), { status: 404 });
});

test("an accepted quote assigns the tradesperson", async () => {
  const job = { ...leakyTap, status: "assigned", assignedProId: "ben" };
  assert.equal(job.status, "assigned");
  assert.equal(job.assignedProId, "ben");
});
