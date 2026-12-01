import { describe, expect, it } from "vitest";
import { nextFollowUpDay } from "@/lib/outreach-safety/follow-up-policy";

const base = { initialSentAt: "2026-12-01T00:00:00Z", now: "2026-12-04T00:00:00Z", optedOut: false, replied: false, cancelled: false, completedDays: [] };

describe("follow-up draft policy", () => {
  it("waits three days", () => {
    expect(nextFollowUpDay({...base, now: "2026-12-03T23:59:59Z"})).toBeNull();
    expect(nextFollowUpDay(base)).toBe(3);
  });
  it("blocks replies, opt-outs and cancellation", () => {
    for (const key of ["replied", "optedOut", "cancelled"] as const) {
      expect(nextFollowUpDay({...base, [key]: true})).toBeNull();
    }
  });
  it("spaces the second follow-up and prevents repeats", () => {
    const second = {...base, now: "2026-12-08T00:00:00Z", completedDays: [3], lastFollowUpSentAt: base.now};
    expect(nextFollowUpDay(second)).toBe(7);
    expect(nextFollowUpDay({...second, completedDays: [3, 7]})).toBeNull();
    expect(nextFollowUpDay({...second, lastFollowUpSentAt: "2026-12-07T00:00:00Z"})).toBeNull();
  });
  it("rejects invalid timestamps", () => {
    expect(nextFollowUpDay({...base, initialSentAt: "invalid"})).toBeNull();
  });
});
