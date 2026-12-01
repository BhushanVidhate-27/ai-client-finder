import { describe, expect, it, vi } from "vitest";
import { runFollowUpCycle } from "@/lib/outreach-safety/follow-up-runner";

describe("follow-up cycle", () => {
  it("reconciles replies before preparing drafts", async () => {
    const order: string[] = [];
    const result = await runFollowUpCycle({
      synchronizeReplies: async () => { order.push("sync"); },
      prepareDrafts: () => { order.push("draft"); return ["draft-id"]; }
    });
    expect(order).toEqual(["sync", "draft"]);
    expect(result).toEqual(["draft-id"]);
  });
  it("does not prepare drafts when inbox synchronization fails", async () => {
    const prepareDrafts = vi.fn(() => []);
    await expect(runFollowUpCycle({
      synchronizeReplies: async () => { throw new Error("Inbox unavailable"); },
      prepareDrafts
    })).rejects.toThrow("Inbox unavailable");
    expect(prepareDrafts).not.toHaveBeenCalled();
  });
});
