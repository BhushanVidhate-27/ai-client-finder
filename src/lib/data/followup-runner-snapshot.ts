import { readFollowUpRunnerState } from "@/lib/data/followup-runner-state";
import { getFollowUpRunnerSecret } from "@/lib/outreach-safety/follow-up-config";
import type { FollowUpRunnerSnapshot } from "@/lib/outreach-safety/follow-up-runner-summary";

export function getFollowUpRunnerSnapshot(): FollowUpRunnerSnapshot | null {
  try {
    return { enabled: getFollowUpRunnerSecret() !== null, ...readFollowUpRunnerState() };
  } catch {
    // The operator can still use their History page if the status read fails.
    return null;
  }
}
