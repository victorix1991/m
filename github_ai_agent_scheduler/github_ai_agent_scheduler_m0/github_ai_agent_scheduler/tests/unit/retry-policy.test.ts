import { describe, expect, it } from "vitest";
import { retryDelaySeconds } from "../../src/core/retry-policy";

describe("retry policy", () => {
  it("stays bounded and deterministic with injected randomness", () => {
    expect(retryDelaySeconds(1, 10, 900, 0)).toBe(5);
    expect(retryDelaySeconds(4, 10, 900, 1)).toBe(160);
  });
});
