import { describe, expect, it } from "vitest";
import { queueStep, queueWarning } from "./queue";

describe("queueWarning", () => {
  const now = 10 * 60 * 1000;
  const running = { status: "running" as const, leaseExpiresAt: now + 60_000, lastActivityAt: null, claimedAt: now - 60_000, phase: null };
  it("flags a past-due lease, then five minutes without progress while running, and names where the job is stuck", () => {
    expect(queueWarning(running, now)).toBeNull();
    expect(queueWarning({ ...running, claimedAt: 0 }, now)).toEqual({ state: "Stalled", evidence: "no progress for 10m while checking out" });
    expect(queueWarning({ ...running, claimedAt: 0, lastActivityAt: 60_000, phase: "detect" }, now)).toEqual({ state: "Stalled", evidence: "no model activity for 9m in Detect" });
    expect(queueWarning({ ...running, leaseExpiresAt: now - 30_000 }, now)).toEqual({ state: "Lease past due", evidence: "by 30s" });
    expect(queueWarning({ ...running, status: "publishing", claimedAt: 0 }, now)).toBeNull();
  });
  it("places a job on the track: waiting, checking out until a model stage reports, publishing once saved", () => {
    expect(queueStep({ status: "queued", phase: null })).toBeNull();
    expect(queueStep({ status: "running", phase: null })).toBe("checkout");
    expect(queueStep({ status: "running", phase: "instructions" })).toBe("checkout");
    expect(queueStep({ status: "running", phase: "validate" })).toBe("validate");
    expect(queueStep({ status: "running", phase: "save" })).toBe("publish");
    expect(queueStep({ status: "publishing", phase: "validate" })).toBe("publish");
  });
});
