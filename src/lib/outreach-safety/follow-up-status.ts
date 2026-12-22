export type FollowUpStopReason = "reply" | "cancelled" | "opt_out" | "stopped";

export interface FollowUpStatus {
  stop: { reason: FollowUpStopReason; at: string } | null;
  steps: Array<{
    id: string;
    day: 3 | 7;
    dueAt: string;
    state: "scheduled" | "draft_prepared" | "sent" | "cancelled";
  }>;
  hasMore: boolean;
}
