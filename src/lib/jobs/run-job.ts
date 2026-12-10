import {
  CAMPAIGN_HEARTBEAT_MS,
  createJob,
  renewCampaignHeartbeat,
  ensureJobStateFresh,
  tryTransitionJobStatus,
  tryStartCampaignExecutionJob,
  type JobType,
} from "@/lib/data/jobs";
import { logActivity } from "@/lib/data/activity";
import {
  clearJobController,
  registerJobController,
} from "@/lib/jobs/registry";
import { JobController, JobStoppedError } from "@/lib/jobs/controller";
import { CampaignBusyError } from "@/lib/campaign-execution/types";

export interface RunJobInput {
  type: JobType | string;
  campaignId?: string | null;
  leadId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface RunJobResult<T> {
  jobId: string;
  result: T;
}

export class JobStopped {
  constructor(public jobId: string) {}
}

/**
 * Wraps a unit of work in a DB-backed job record with a cooperative
 * controller. On completion the job is marked completed; on JobStoppedError it
 * is marked stopped (the work performed so far is preserved by the caller);
 * on any other error it is marked failed.
 */
export async function runJob<T>(
  input: RunJobInput,
  work: (controller: JobController) => Promise<T>,
): Promise<RunJobResult<T>> {
  // Before operating on the job store, recover jobs left running/stopping by
  // a previous process so stale work is never reported as completed.
  ensureJobStateFresh();

  const isCampaign = input.type === "campaign_orchestration";
  const campaignId = input.campaignId;
  if (isCampaign && !campaignId) throw new Error("Campaign ID required.");
  const job = isCampaign && campaignId
    ? tryStartCampaignExecutionJob(campaignId, input.metadata ?? {})
    : createJob(input);
  if (!job) throw new CampaignBusyError(campaignId!);

  const controller = new JobController(job.id);
  registerJobController(controller);
  if (!isCampaign) {
    tryTransitionJobStatus(job.id, ["queued"], "running", {
      startedAt: new Date().toISOString(),
      currentStep: "starting",
    });
  }
  const heartbeat = isCampaign ? setInterval(() => {
    try {
      renewCampaignHeartbeat(job.id);
    } catch {
      // A missed notification is shown as stale. Failure to renew must never
      // release the running job or retry any side effect.
    }
  }, CAMPAIGN_HEARTBEAT_MS) : null;
  heartbeat?.unref();
  try {
    logActivity({
      action: "job.started",
      jobId: job.id,
      campaignId: input.campaignId ?? null,
      leadId: input.leadId ?? null,
      metadata: { type: input.type },
    });
    const result = await work(controller);
    controller.assertNotStopped();
    tryTransitionJobStatus(job.id, ["running", "paused", "queued"], "completed", {
      progress: 100,
      currentStep: "completed",
      completedAt: new Date().toISOString(),
    });
    logActivity({
      action: "job.completed",
      jobId: job.id,
      campaignId: input.campaignId ?? null,
      leadId: input.leadId ?? null,
      metadata: { type: input.type },
    });
    return { jobId: job.id, result };
  } catch (error) {
    if (error instanceof JobStoppedError) {
      tryTransitionJobStatus(
        job.id,
        ["running", "paused", "queued", "stopping"],
        "stopped",
        {
          currentStep: "stopped",
          stoppedAt: new Date().toISOString(),
        },
      );
      logActivity({
        action: "job.stopped",
        jobId: job.id,
        campaignId: input.campaignId ?? null,
        leadId: input.leadId ?? null,
        metadata: { type: input.type },
      });
      throw new JobStopped(job.id);
    }
    const message = error instanceof Error ? error.message : "Job failed.";
    tryTransitionJobStatus(
      job.id,
      ["running", "paused", "queued", "stopping"],
      "failed",
      {
        currentStep: "failed",
        completedAt: new Date().toISOString(),
        error: message,
      },
    );
    logActivity({
      action: "job.failed",
      jobId: job.id,
      campaignId: input.campaignId ?? null,
      leadId: input.leadId ?? null,
      metadata: { type: input.type, error: message },
    });
    throw error;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    clearJobController(job.id);
  }
}