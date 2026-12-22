export type FollowUpRunnerSnapshot = {
  enabled: boolean;
  state: "never_run" | "idle" | "stale" | "running";
  startedAt: string | null;
  leaseExpiresAt: string | null;
  lastResult: {
    outcome: "succeeded" | "failed" | "expired";
    finishedAt: string | null;
    prepared: number | null;
  } | null;
};

export function describeFollowUpRunner(snapshot: FollowUpRunnerSnapshot | null) {
  if (!snapshot) {
    return { label: "Status unavailable", detail: "Refresh the status to check again.", tone: "warning" } as const;
  }
  if (!snapshot.enabled) {
    return { label: "Scheduler disabled", detail: "Scheduled draft preparation is turned off.", tone: "neutral" } as const;
  }
  switch (snapshot.state) {
    case "never_run":
      return { label: "No runs yet", detail: "The scheduler is enabled. No run has been recorded.", tone: "neutral" } as const;
    case "stale":
      return { label: "Last run expired", detail: "The worker didn’t finish. Check existing drafts before retrying.", tone: "warning" } as const;
    case "running":
      return { label: "Run in progress", detail: "The worker is checking for replies before preparing drafts.", tone: "active" } as const;
    case "idle":
      return snapshot.lastResult?.outcome === "failed"
        ? { label: "Last run blocked", detail: "The worker couldn’t finish checking for drafts. Check worker logs before retrying.", tone: "warning" } as const
        : { label: "Waiting for next run", detail: "The worker is idle.", tone: "neutral" } as const;
  }
}

export function describeFollowUpResult(result: FollowUpRunnerSnapshot["lastResult"]) {
  if (!result) return "No completed run recorded";
  if (result.outcome === "failed") return "Blocked";
  if (result.outcome === "expired") return "Expired";
  if (result.prepared === null) return "Completed";
  return result.prepared === 1 ? "1 draft prepared" : `${result.prepared} drafts prepared`;
}
