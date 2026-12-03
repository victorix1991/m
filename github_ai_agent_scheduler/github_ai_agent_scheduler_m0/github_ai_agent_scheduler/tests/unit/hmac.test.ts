import { describe, expect, it } from "vitest";
import { constantTimeEqual } from "../../src/security/crypto";

describe("constant-time equality helper", () => {
  it("compares equal strings", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "ab")).toBe(false);
  });
});
