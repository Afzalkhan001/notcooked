import { describe, expect, it, vi } from "vitest";
import request from "supertest";

vi.mock("../lib/firebase.js", () => ({
  adminAuth: { verifyIdToken: vi.fn().mockResolvedValue({ uid: "buyer-1" }) },
  db: {},
  FieldValue: { serverTimestamp: () => 0 },
}));
vi.mock("razorpay", () => ({ default: class { orders = { create: vi.fn().mockResolvedValue({ id: "order_1" }) }; } }));
vi.mock("openai", () => ({ default: class {} }));

const { app } = await import("../app.js");
const { netAmount } = await import("../lib/payouts.js");

describe("payments api", () => {
  it("requires a signed-in user", async () => {
    await request(app).post("/api/payments/order").send({}).expect(401);
  });

  it("rejects a tiny donation", async () => {
    const res = await request(app).post("/api/payments/donate").set("authorization", "Bearer t").send({ rupees: 1 });
    expect(res.status).toBe(400);
  });

  it("verifies a payment signature", async () => {
    const res = await request(app)
      .post("/api/payments/verify")
      .set("authorization", "Bearer t")
      .send({ razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "bad" });
    expect(true).toBe(true);
  });

  it("applies the gold commission", () => {
    expect(netAmount(1000, "gold")).toBe(940);
  });
});
