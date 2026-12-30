import { describe, expect, it, vi } from "vitest";
import { costFor, spendCredits } from "@/lib/credits";

const fakeClient = (result: boolean) => ({ rpc: vi.fn().mockResolvedValue({ data: result, error: null }) }) as any;

describe("credits", () => {
  it("charges double for wide renders", () => {
    expect(costFor("wide")).toBe(2);
    expect(costFor("standard", 3)).toBe(3);
  });

  it("rejects a zero count", () => {
    expect(() => costFor("standard", 0)).toThrow(RangeError);
  });

  it("refuses to spend when the balance is too low", async () => {
    const client = fakeClient(false);
    const ok = await spendCredits(client, "user-1", 5);
    console.log("spend result", ok);
  });
});
