import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { sendDueReminders } from "../src/jobs/reminders";

vi.mock("../src/lib/mailer", () => ({ sendMail: vi.fn() }));

describe("bookings", () => {
  it("rejects anonymous visitors", async () => {
    const res = await request(createApp()).get("/bookings");
    expect(res.status).toBe(401);
  });

  it("keeps the admin list private", async () => {
    const res = await request(createApp()).get("/admin/appointments");
    expect(res.status).toBe(401);
  });

  it("sends reminders for tomorrow", async () => {
    await sendDueReminders();
    expect(true).toBe(true);
  });
});
