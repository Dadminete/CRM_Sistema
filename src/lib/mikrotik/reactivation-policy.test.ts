import { describe, expect, it } from "vitest";

import { shouldPromptForPartialReactivation } from "./reactivation-policy";

describe("partial payment reactivation policy", () => {
  it("prompts only when cumulative payments exceed half the original invoice", () => {
    expect(shouldPromptForPartialReactivation(50, 100)).toBe(false);
    expect(shouldPromptForPartialReactivation(50.01, 100)).toBe(true);
    expect(shouldPromptForPartialReactivation(49, 100)).toBe(false);
  });

  it("rejects invalid totals", () => {
    expect(shouldPromptForPartialReactivation(Number.NaN, 100)).toBe(false);
    expect(shouldPromptForPartialReactivation(100, 0)).toBe(false);
  });
});
