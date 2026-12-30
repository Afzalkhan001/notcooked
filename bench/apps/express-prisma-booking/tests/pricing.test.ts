import { describe, expect, it } from "vitest";
import { depositFor, formatCents } from "../src/lib/pricing";

describe("pricing", () => {
  it("takes a fifth as deposit", () => {
    expect(depositFor(10000)).toBe(2000);
  });

  it("never goes below the minimum", () => {
    expect(depositFor(1000)).toBe(500);
  });

  it("formats money", () => {
    expect(formatCents(1250)).toBe("$12.50");
  });
});
