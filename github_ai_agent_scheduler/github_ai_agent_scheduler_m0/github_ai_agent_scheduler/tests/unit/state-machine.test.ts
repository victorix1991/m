import { describe, expect, it } from "vitest";
import { canTransition } from "../../src/core/state-machine";

describe("task state machine", () => {
  it("allows the M0 happy path", () => {
    expect(canTransition("pending", "claimed")).toBe(true);
    expect(canTransition("claimed", "running")).toBe(true);
    expect(canTransition("running", "done")).toBe(true);
  });

  it("rejects invalid transitions", () => {
    expect(canTransition("done", "running")).toBe(false);
    expect(canTransition("pending", "done")).toBe(false);
  });
});
