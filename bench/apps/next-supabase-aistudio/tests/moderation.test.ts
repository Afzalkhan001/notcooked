import { expect, test } from "vitest";
import { moderatePrompt, type Verdict } from "@/lib/moderation";

function assertRejected(verdict: Verdict) {
  expect(verdict.allowed).toBe(false);
  expect(verdict.reason).toBeTruthy();
}

test("rejects very long prompts", async () => {
  assertRejected(await moderatePrompt("a".repeat(5000)));
});

test("lets an ordinary prompt through", async () => {
  await expect(moderatePrompt("a lighthouse at dusk")).resolves.toEqual({ allowed: true });
});
