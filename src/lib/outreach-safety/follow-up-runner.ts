import { prepareDueFollowUpDrafts } from "@/lib/data/followup-drafts";

export interface FollowUpRunnerDependencies {
  /** Must finish authenticated inbox reconciliation or reject on failure. */
  synchronizeReplies: () => Promise<void>;
  prepareDrafts?: (now: string) => string[];
}

export async function runFollowUpCycle(deps: FollowUpRunnerDependencies, now = new Date().toISOString()): Promise<string[]> {
  if (!Number.isFinite(Date.parse(now))) throw new Error("Invalid follow-up clock");
  await deps.synchronizeReplies();
  return (deps.prepareDrafts ?? prepareDueFollowUpDrafts)(now);
}
