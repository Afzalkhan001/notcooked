import { beforeEach } from "vitest";

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl || !testUrl.endsWith("_test")) {
  throw new Error("TEST_DATABASE_URL must point at a database whose name ends in _test");
}
process.env.DATABASE_URL = testUrl;

beforeEach(async () => {
  const { prisma } = await import("../src/lib/prisma");
  await prisma.appointment.deleteMany();
  await prisma.service.deleteMany();
  await prisma.user.deleteMany();
});
