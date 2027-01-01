import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanTerm, clerkSchema, daySchema, saleSchema } from "../src/lib/schemas.js";

const sale = { allocationId: 4, seats: 2, guestName: "  Ada Byrne ", payment: "cash" };

test("a sale keeps the values of the till", () => {
  const parsed = saleSchema.parse(sale);
  assert.equal(parsed.guestName, "Ada Byrne");
  assert.equal(parsed.station, "foyer");
  assert.equal(parsed.seats, 2);
});

test("a sale needs at least one seat", () => {
  assert.equal(saleSchema.safeParse({ ...sale, seats: 0 }).success, false);
});

test("a search term is one short line", () => {
  assert.equal(cleanTerm("  ada \n byrne "), "ada byrne");
  assert.equal(cleanTerm("x".repeat(100)).length, 60);
  assert.equal(cleanTerm(undefined), "");
});

test("a day has the form year-month-day", () => {
  assert.equal(daySchema.safeParse("2026-11-04").success, true);
  assert.equal(daySchema.safeParse("../2026-11-04").success, false);
});

test("a new clerk needs a long password", () => {
  const clerk = { email: "Noor@example.com", name: "Noor", role: "clerk", password: "Practice-Till-1010" };
  assert.equal(clerkSchema.parse(clerk).email, "noor@example.com");
  assert.equal(clerkSchema.safeParse({ ...clerk, password: "short" }).success, false);
});
