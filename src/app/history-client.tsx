"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import FollowUpRunnerPanel from "./follow-up-runner-panel";
import DeploymentProviderCheck from "./deployment-provider-check";
import type { FollowUpRunnerSnapshot } from "@/lib/outreach-safety/follow-up-runner-summary";
import type { CampaignExecutionGuard } from "@/lib/data/jobs";
import type { FollowUpStatus } from "@/lib/outreach-safety/follow-up-status";
import { useRouter, useSearchParams } from "next/navigation";

interface CampaignSummaryItem {
  id: string;
  niche: string;
  location: string;
  requestedLeadCount: number;
  status: string;
  leadCount: number;
  createdAt: string;
  updatedAt: string;
}

interface LeadItem {
  leadId: string;
  placeId: string;
  businessName: string;
  address: string;
  qualified: boolean;
  score: number;
  hasContact: boolean;
  websiteVersions: number;
  latestWebsiteVersion: number | null;
  existing: boolean;
}

interface CampaignLeadView {
  leadId: string;
  placeId: string;
  businessName: string;
  address: string;
  qualification?: {
    opportunityScore?: number;
    qualified?: boolean;
    qualificationStatus?: string;
    websiteOpportunity?: "NO_WEBSITE" | "NEEDS_REDESIGN" | "GOOD_WEBSITE" | "UNKNOWN" | null;
  } | null;
  contactDiscovery?: { contactMethod?: string } | null;
  duplicateInfo?: {
    websiteVersions?: number;
    latestWebsiteVersion?: number | null;
  } | null;
  existing?: boolean;
}

interface WebsiteVersionItem {
  projectId: string;
  leadId: string;
  version: number;
  status: string;
  isCurrent: boolean;
  createdAt: string;
  buildStatus?: string | null;
  qaStatus?: string | null;
  artifactHash?: string | null;
}

interface JobItem {
  id: string;
  type: string;
  status: string;
  progress: number;
  error: string | null;
  createdAt: string;
}

interface ActivityItem {
  id: string;
  action: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

interface CampaignDetailResponse {
  campaign: CampaignSummaryItem;
  leads: LeadItem[];
  activity: ActivityItem[];
  executionGuard: CampaignExecutionGuard;
}

interface DeploymentItem {
  id: string;
  version: number;
  provider: string;
  status: string;
  confirmationRequired: boolean;
  deploymentUrl: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

interface LeadDetailResponse {
  lead: {
    leadId: string;
    placeId: string;
    businessName: string;
    address: string;
    googleMapsUrl: string;
    websiteUrl?: string;
    qualification: {
      opportunityScore: number;
      qualified: boolean;
      reason: string;
      qualificationStatus: string;
      websiteOpportunity?: "NO_WEBSITE" | "NEEDS_REDESIGN" | "GOOD_WEBSITE" | "UNKNOWN" | null;
    } | null;
    contactDiscovery: {
      email: string | null;
      phone: string | null;
      contactMethod: string;
    } | null;
  };
  research: unknown;
  researchUpdatedAt: string | null;
  websiteVersions: WebsiteVersionItem[];
  jobs: JobItem[];
  activity: ActivityItem[];
  campaignIds: string[];
  deployments: DeploymentItem[];
  outreachDrafts: OutreachDraftItem[];
  outreachApprovals: OutreachApprovalItem[];
  outreachOptOut: OutreachOptOutItem | null;
  outreachSends: OutreachSendItem[];
  followUpStatus: FollowUpStatus;
}

interface OutreachDraftItem {
  id: string;
  leadId: string;
  subject: string | null;
  body: string;
  contentHash: string;
  status: string;
  websiteVersionId: string | null;
  websiteUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

interface OutreachApprovalItem {
  id: string;
  leadId: string;
  draftId: string;
  recipientEmail: string;
  draftHash: string;
  status: string;
  createdBy: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface OutreachOptOutItem {
  leadId: string;
  signal: string;
  source: string;
  createdAt: string;
}

interface OutreachSendItem {
  id: string;
  leadId: string;
  draftId: string;
  recipientEmail: string;
  draftHash: string;
  idempotencyKey: string;
  decision: string;
  status: string;
  websiteVersionId: string | null;
  deploymentUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

interface SendStatusPreview {
  ok: boolean;
  ready: boolean;
  alreadySent: boolean;
  blockedReason: string | null;
  prospect: { id: string; businessName: string };
  recipientEmail: string | null;
  draft: { id: string; subject: string | null; status: string };
  campaign: { id: string | null; status: string | null };
  optOut: boolean;
  provider: { id: string; configured: boolean };
  agent8: { decision: string };
  agent10: { decision: string };
  approval: {
    valid: boolean;
    boundToDraft: boolean;
    boundToRecipient: boolean;
    boundToProspect: boolean;
  };
}

function fromCampaignLeadView(view: CampaignLeadView): LeadItem {
  const qualification = view.qualification ?? null;
  return {
    leadId: view.leadId,
    placeId: view.placeId,
    businessName: view.businessName,
    address: view.address,
    qualified: qualification?.qualified ?? false,
    score: qualification?.opportunityScore ?? 0,
    hasContact:
      qualification?.qualificationStatus === "available" &&
      Boolean(view.contactDiscovery?.contactMethod),
    websiteVersions: view.duplicateInfo?.websiteVersions ?? 0,
    latestWebsiteVersion: view.duplicateInfo?.latestWebsiteVersion ?? null,
    existing: Boolean(view.existing),
  };
}

function fromJobRow(job: {
  id: string;
  type: string;
  status: string;
  progress: number;
  error: string | null;
  createdAt: string;
}): JobItem {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    progress: job.progress,
    error: job.error,
    createdAt: job.createdAt,
  };
}

function fromActivityRow(activity: {
  id: string;
  action: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}): ActivityItem {
  return {
    id: activity.id,
    action: activity.action,
    metadata: activity.metadata,
    createdAt: activity.createdAt,
  };
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString();
}

function statusClass(status: string): string {
  switch (status) {
    case "completed":
      return "text-green-700 bg-green-50";
    case "running":
      return "text-blue-700 bg-blue-50";
    case "paused":
      return "text-amber-700 bg-amber-50";
    case "stopped":
    case "stopping":
      return "text-red-700 bg-red-50";
    default:
      return "text-gray-700 bg-gray-100";
  }
}

function versionStatusClass(
  kind: "build" | "qa" | "version",
  status: string | null | undefined,
): string {
  const value = status ?? "pending";
  switch (value) {
    case "success":
    case "pass":
      return "text-green-700 bg-green-50";
    case "current":
    case "ready":
      return "text-blue-700 bg-blue-50";
    case "failed":
    case "fail":
      return "text-red-700 bg-red-50";
    case "stopped":
      return "text-red-700 bg-red-50";
    case "pending":
      return "text-gray-600 bg-gray-100";
    case "building":
    case "qa":
      return "text-amber-700 bg-amber-50";
    default:
      return kind === "version"
        ? "text-gray-700 bg-gray-100"
        : "text-gray-600 bg-gray-100";
  }
}

function mapLeadDetail(data: LeadDetailResponse): LeadDetailResponse {
  return {
    lead: {
      leadId: data.lead.leadId,
      placeId: data.lead.placeId,
      businessName: data.lead.businessName,
      address: data.lead.address,
      googleMapsUrl: data.lead.googleMapsUrl,
      websiteUrl: data.lead.websiteUrl,
      qualification: data.lead.qualification ?? null,
      contactDiscovery: data.lead.contactDiscovery ?? null,
    },
    research: data.research,
    researchUpdatedAt: data.researchUpdatedAt,
    websiteVersions: data.websiteVersions.map((version) => ({
      projectId: version.projectId,
      leadId: version.leadId,
      version: version.version,
      status: version.status,
      isCurrent: version.isCurrent,
      createdAt: version.createdAt,
      buildStatus: version.buildStatus ?? null,
      qaStatus: version.qaStatus ?? null,
      artifactHash: version.artifactHash ?? null,
    })),
    jobs: data.jobs.map((job) => fromJobRow(job)),
    activity: data.activity.map((item) => fromActivityRow(item)),
    campaignIds: data.campaignIds,
    deployments: data.deployments,
    outreachDrafts: data.outreachDrafts,
    outreachApprovals: data.outreachApprovals,
    outreachOptOut: data.outreachOptOut ?? null,
    outreachSends: data.outreachSends,
    followUpStatus: data.followUpStatus,
  };
}

export default function HistoryClient({ followUpRunnerSnapshot }: { followUpRunnerSnapshot: FollowUpRunnerSnapshot | null }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const leadParam = searchParams.get("lead");
  const [campaigns, setCampaigns] = useState<CampaignSummaryItem[]>([]);
  const [campaignDetail, setCampaignDetail] =
    useState<CampaignDetailResponse | null>(null);
  const [leadDetail, setLeadDetail] = useState<LeadDetailResponse | null>(null);
  const [loadingCampaigns, setLoadingCampaigns] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(Boolean(leadParam));
  const [error, setError] = useState<string | null>(null);

  const loadCampaigns = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/history/campaigns");
      if (!response.ok) {
        throw new Error("Failed to load campaigns.");
      }
      const data = (await response.json()) as {
        campaigns: CampaignSummaryItem[];
      };
      setCampaigns(data.campaigns);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Load failed.");
    } finally {
      setLoadingCampaigns(false);
    }
  }, []);

  const loadCampaign = useCallback(async (id: string) => {
    setLoadingDetail(true);
    setLeadDetail(null);
    setError(null);
    try {
      const response = await fetch(`/api/admin/history/campaigns/${id}`, { cache: "no-store" });
      if (!response.ok) {
        throw new Error("Failed to load campaign.");
      }
      const data = (await response.json()) as CampaignDetailResponse;
      setCampaignDetail({
        campaign: data.campaign,
        leads: data.leads.map((lead) => fromCampaignLeadView(lead)),
        activity: data.activity.map((item) => fromActivityRow(item)),
        executionGuard: data.executionGuard,
      });
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Load failed.");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const loadLead = useCallback(async (id: string) => {
    setLoadingDetail(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/history/leads/${id}`);
      if (!response.ok) {
        throw new Error("Failed to load lead.");
      }
      const data = (await response.json()) as LeadDetailResponse;
      setLeadDetail(mapLeadDetail(data));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Load failed.");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/admin/history/campaigns");
        if (cancelled) return;
        if (!response.ok) {
          throw new Error("Failed to load campaigns.");
        }
        const data = (await response.json()) as {
          campaigns: CampaignSummaryItem[];
        };
        setCampaigns(data.campaigns);
      } catch (loadError) {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : "Load failed.",
          );
        }
      } finally {
        if (!cancelled) setLoadingCampaigns(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!leadParam) return;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(`/api/admin/history/leads/${leadParam}`);
        if (cancelled) return;
        if (!response.ok) {
          throw new Error("Failed to load lead.");
        }
        const data = (await response.json()) as LeadDetailResponse;
        setLeadDetail(mapLeadDetail(data));
      } catch (loadError) {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : "Load failed.",
          );
        }
      } finally {
        if (!cancelled) setLoadingDetail(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [leadParam]);

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <h1 className="text-lg font-semibold text-gray-900">
            Campaign &amp; Lead History
          </h1>
          <div className="flex items-center gap-3 text-sm">
            <Link
              href="/"
              className="font-medium text-blue-600 hover:text-blue-800"
            >
              Back to home
            </Link>
            <button
              onClick={() => {
                void loadCampaigns();
              }}
              className="rounded-md border border-gray-300 px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50"
            >
              Refresh
            </button>
            <button
              onClick={() => {
                router.push("/api/auth/logout");
              }}
              className="rounded-md bg-gray-900 px-3 py-1.5 font-medium text-gray-100 hover:bg-gray-700"
            >
              Logout
            </button>
          </div>
        </div>
      </header>

      <FollowUpRunnerPanel snapshot={followUpRunnerSnapshot} />
      <main className="mx-auto grid max-w-7xl gap-6 px-4 py-6 lg:grid-cols-[300px_1fr]">
        <aside className="rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Campaigns ({campaigns.length})
          </h2>
          {loadingCampaigns ? (
            <p className="text-sm text-gray-500">Loading…</p>
          ) : campaigns.length === 0 ? (
            <p className="text-sm text-gray-500">
              No campaigns yet. Run a discovery from the home page.
            </p>
          ) : (
            <ul className="space-y-2">
              {campaigns.map((campaign) => (
                <li key={campaign.id}>
                  <button
                    onClick={() => {
                      void loadCampaign(campaign.id);
                    }}
                    className={`w-full rounded-md border px-3 py-2 text-left transition-colors ${
                      campaignDetail?.campaign.id !== campaign.id
                        ? "border-transparent hover:bg-gray-50"
                        : "border-blue-200 bg-blue-50"
                    }`}
                  >
                    <div className="text-sm font-medium text-gray-900">
                      {campaign.niche}
                    </div>
                    <div className="text-xs text-gray-500">
                      {campaign.location} · {campaign.leadCount} lead
                      {campaign.leadCount === 1 ? "" : "s"} · {campaign.status}
                    </div>
                    <div className="text-xs text-gray-400">
                      {formatDate(campaign.createdAt)}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="rounded-lg border border-gray-200 bg-white p-4">
          {error ? (
            <p className="text-sm text-red-600">{error}</p>
          ) : loadingDetail ? (
            <p className="text-sm text-gray-500">Loading…</p>
          ) : leadDetail ? (
            <LeadDetailPane
              lead={leadDetail.lead}
              research={leadDetail.research}
              researchUpdatedAt={leadDetail.researchUpdatedAt}
              websiteVersions={leadDetail.websiteVersions}
              jobs={leadDetail.jobs}
              activity={leadDetail.activity}
              campaignIds={leadDetail.campaignIds}
              deployments={leadDetail.deployments}
              outreachDrafts={leadDetail.outreachDrafts}
              outreachApprovals={leadDetail.outreachApprovals}
              outreachOptOut={leadDetail.outreachOptOut}
              outreachSends={leadDetail.outreachSends}
              followUpStatus={leadDetail.followUpStatus}
              onRefresh={() => void loadLead(leadDetail.lead.leadId)}
              onOutreachStopped={(status) => setLeadDetail(current =>
                current?.lead.leadId === leadDetail.lead.leadId ? { ...current, followUpStatus: status } : current
              )}
            />
          ) : campaignDetail ? (
            <CampaignDetailPane
              campaign={campaignDetail.campaign}
              leads={campaignDetail.leads}
              activity={campaignDetail.activity}
              executionGuard={campaignDetail.executionGuard}
              onRefresh={() => { void loadCampaign(campaignDetail.campaign.id); }}
              onSelectLead={(id) => {
                void loadLead(id);
              }}
            />
          ) : (
            <div className="py-12 text-center">
              <p className="text-gray-500">
                Select a campaign to view its leads and activity, or open a
                specific lead from a duplicate notice.
              </p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function CampaignDetailPane({
  campaign,
  leads,
  activity,
  executionGuard,
  onRefresh,
  onSelectLead,
}: {
  campaign: CampaignSummaryItem;
  leads: LeadItem[];
  activity: ActivityItem[];
  executionGuard: CampaignExecutionGuard;
  onRefresh: () => void;
  onSelectLead: (id: string) => void;
}) {
  const [reconcileBusy, setReconcileBusy] = useState(false);
  const [reconcileNote, setReconcileNote] = useState<{
    kind: "ok" | "error";
    text: string;
    claims?: Array<{ jobId: string; reason: string; heartbeatAgeMs: number | null }>;
  } | null>(null);

  const releaseExecutionClaim = async () => {
    setReconcileBusy(true);
    setReconcileNote(null);
    try {
      const response = await fetch(
        `/api/admin/history/campaigns/${encodeURIComponent(campaign.id)}/reconcile`,
        { method: "POST" },
      );
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        released?: Array<{ jobId: string; reason: string; heartbeatAgeMs: number | null }>;
        claims?: Array<{ jobId: string; reason: string; heartbeatAgeMs: number | null }>;
      };
      if (!response.ok) {
        setReconcileNote({
          kind: "error",
          text: data.error ?? "Reconciliation was blocked. Refresh and review the claim.",
          claims: data.claims,
        });
      } else {
        setReconcileNote({
          kind: "ok",
          text: `Released ${data.released?.length ?? 0} orphaned execution claim(s). No work was retried and no provider was contacted.`,
          claims: data.released,
        });
        onRefresh();
      }
    } catch {
      setReconcileNote({
        kind: "error",
        text: "Could not reach the reconciliation endpoint. Refresh and try again.",
      });
    } finally {
      setReconcileBusy(false);
    }
  };

  const claimLabel = (claim: { jobId: string; reason: string; heartbeatAgeMs: number | null }) =>
    `${claim.jobId.slice(0, 8)} · ${claim.reason} · ${
      claim.heartbeatAgeMs === null
        ? "no heartbeat"
        : claim.heartbeatAgeMs < 0
          ? "heartbeat ahead of clock"
          : `${Math.round(claim.heartbeatAgeMs / 1000)}s old`
    }`;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">
          {campaign.niche} in {campaign.location}
        </h2>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-500">
          <span
            className={`rounded-full px-2 py-0.5 font-medium ${statusClass(
              campaign.status,
            )}`}
          >
            {campaign.status}
          </span>
          <span>
            Requested: {campaign.requestedLeadCount} · Found: {leads.length}
          </span>
          <span>Created: {formatDate(campaign.createdAt)}</span>
        </div>
      </div>

      <section aria-label="Campaign execution guard" className="rounded-lg border border-gray-200 p-4">
        <h3 className="text-sm font-semibold text-gray-900">Campaign execution</h3>
        <p className="mt-1 text-sm text-gray-700">
          {executionGuard === "recent_signal"
            ? "Recent worker signal. Another run is blocked."
            : executionGuard === "needs_review"
              ? "Worker status needs review. Another run is blocked until existing work is reconciled."
              : "No active execution is holding this campaign."}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button type="button" onClick={onRefresh} className="text-sm font-medium text-blue-700">
            Refresh campaign status
          </button>
          {executionGuard === "needs_review" ? (
            <button
              type="button"
              onClick={() => void releaseExecutionClaim()}
              disabled={reconcileBusy || campaign.status !== "stopped"}
              className="rounded-md border border-amber-300 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50"
              title={
                campaign.status !== "stopped"
                  ? "Stop the campaign first, then release its orphaned claim."
                  : "Release only provably stale execution claims after review."
              }
            >
              {reconcileBusy ? "Reconciling…" : "Release orphaned execution claim"}
            </button>
          ) : null}
        </div>
        {campaign.status !== "stopped" && executionGuard === "needs_review" ? (
          <p className="mt-1 text-xs text-gray-500">
            Stop the campaign before releasing its execution claim.
          </p>
        ) : null}
        {reconcileNote ? (
          <div
            role="status"
            className={`mt-2 rounded-md border p-2 text-xs ${
              reconcileNote.kind === "ok"
                ? "border-green-200 bg-green-50 text-green-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            <p>{reconcileNote.text}</p>
            {reconcileNote.claims && reconcileNote.claims.length > 0 ? (
              <ul className="mt-1 list-inside list-disc space-y-0.5">
                {reconcileNote.claims.map((claim) => (
                  <li key={claim.jobId}>{claimLabel(claim)}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </section>

      <div>
        <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
          Leads ({leads.length})
        </h3>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                <th className="px-2 py-2">Business</th>
                <th className="px-2 py-2">Score</th>
                <th className="px-2 py-2">Contact</th>
                <th className="px-2 py-2">Versions</th>
                <th className="px-2 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {leads.map((lead) => (
                <tr key={lead.leadId} className="hover:bg-gray-50">
                  <td className="px-2 py-2">
                    <button
                      onClick={() => onSelectLead(lead.leadId)}
                      className="text-left font-medium text-blue-600 hover:text-blue-800"
                    >
                      {lead.businessName}
                    </button>
                    <div className="text-xs text-gray-500">{lead.address}</div>
                  </td>
                  <td className="px-2 py-2 font-medium">{lead.score}</td>
                  <td className="px-2 py-2">{lead.hasContact ? "Yes" : "No"}</td>
                  <td className="px-2 py-2">
                    {lead.websiteVersions > 0
                      ? lead.websiteVersions.toString()
                      : "—"}
                  </td>
                  <td className="px-2 py-2">
                    {lead.existing ? (
                      <span className="rounded-full bg-purple-50 px-2 py-0.5 text-xs font-medium text-purple-700">
                        Existing
                      </span>
                    ) : lead.qualified ? (
                      <span className="rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700">
                        Qualified
                      </span>
                    ) : (
                      <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
                        Not qualified
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
          Activity ({activity.length})
        </h3>
        {activity.length === 0 ? (
          <p className="text-sm text-gray-500">No activity recorded.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {activity.map((item) => (
              <li key={item.id} className="flex items-baseline gap-3">
                <span className="w-40 shrink-0 text-xs text-gray-400">
                  {formatDate(item.createdAt)}
                </span>
                <span className="font-medium text-gray-800">{item.action}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function LeadDetailPane({
  lead,
  research,
  researchUpdatedAt,
  websiteVersions,
  jobs,
  activity,
  campaignIds,
  deployments,
  outreachDrafts,
  outreachApprovals,
  outreachOptOut,
  outreachSends,
  followUpStatus,
  onOutreachStopped,
  onRefresh,
}: {
  lead: LeadDetailResponse["lead"];
  research: unknown;
  researchUpdatedAt: string | null;
  websiteVersions: WebsiteVersionItem[];
  jobs: JobItem[];
  activity: ActivityItem[];
  campaignIds: string[];
  deployments: DeploymentItem[];
  outreachDrafts: OutreachDraftItem[];
  outreachApprovals: OutreachApprovalItem[];
  outreachOptOut: OutreachOptOutItem | null;
  outreachSends: OutreachSendItem[];
  followUpStatus: FollowUpStatus;
  onOutreachStopped: (status: FollowUpStatus) => void;
  onRefresh: () => void;
}) {
  const qualification = lead.qualification;
  const contact = lead.contactDiscovery;
  const currentVersion = websiteVersions.find(
    (version) => version.isCurrent,
  )?.version ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            {lead.businessName}
          </h2>
          <div className="mt-1 text-sm text-gray-500">{lead.address}</div>
          <div className="mt-0.5 text-xs text-gray-400">Place ID: {lead.placeId}</div>
        </div>
        <div className="flex gap-2 text-sm">
          <a
            href={lead.googleMapsUrl}
            target="_blank"
            rel="noreferrer"
            className="rounded-md border border-gray-300 px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50"
          >
            Google Maps
          </a>
          {lead.websiteUrl ? (
            <a
              href={lead.websiteUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-md border border-gray-300 px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50"
            >
              Website
            </a>
          ) : null}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-md border border-gray-200 p-3">
          <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Qualification
          </h3>
          {qualification ? (
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-gray-500">Score</dt>
                <dd className="font-medium">{qualification.opportunityScore}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500">Qualified</dt>
                <dd>{qualification.qualified ? "Yes" : "No"}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500">Status</dt>
                <dd>{qualification.qualificationStatus}</dd>
              </div>
              {qualification.websiteOpportunity && (
                <div className="flex justify-between">
                  <dt className="text-gray-500">Website</dt>
                  <dd>
                    {({
                      NO_WEBSITE: "No website",
                      NEEDS_REDESIGN: "Needs redesign",
                      GOOD_WEBSITE: "Good website",
                      UNKNOWN: "Unknown",
                    })[qualification.websiteOpportunity]}
                  </dd>
                </div>
              )}
              <p className="pt-1 text-xs text-gray-600">{qualification.reason}</p>
            </dl>
          ) : (
            <p className="text-sm text-gray-500">Not qualified.</p>
          )}
        </section>

        <section className="rounded-md border border-gray-200 p-3">
          <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Contact Discovery
          </h3>
          {contact ? (
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-gray-500">Email</dt>
                <dd className="font-medium">{contact.email ?? "—"}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500">Phone</dt>
                <dd className="font-medium">{contact.phone ?? "—"}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500">Method</dt>
                <dd className="font-medium">{contact.contactMethod}</dd>
              </div>
            </dl>
          ) : (
            <p className="text-sm text-gray-500">No contact data.</p>
          )}
        </section>
      </div>

      <section className="rounded-md border border-gray-200 p-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
            Website Versions ({websiteVersions.length})
          </h3>
          <span className="text-xs text-gray-400">
            {currentVersion ? `Current version: v${currentVersion}` : "No current version yet"}
            {campaignIds.length > 0
              ? ` · In campaigns: ${campaignIds.join(", ")}`
              : ""}
          </span>
        </div>
        {websiteVersions.length === 0 ? (
          <p className="text-sm text-gray-500">
            No website versions generated yet.
          </p>
        ) : (
          <ul className="divide-y divide-gray-100 text-sm">
            {websiteVersions.map((version) => (
              <li
                key={version.projectId}
                className="flex items-center justify-between gap-2 py-2"
              >
                <span className="min-w-0">
                  <span className="font-medium text-gray-900">
                    Version {version.version}
                  </span>{" "}
                  <span className="text-xs text-gray-400">
                    · {formatDate(version.createdAt)}
                  </span>
                  {version.buildStatus || version.qaStatus ? (
                    <span className="flex flex-wrap gap-1 pt-1">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${versionStatusClass(
                          "build",
                          version.buildStatus,
                        )}`}
                      >
                        build: {version.buildStatus ?? "pending"}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${versionStatusClass(
                          "qa",
                          version.qaStatus,
                        )}`}
                      >
                        qa: {version.qaStatus ?? "pending"}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${versionStatusClass(
                          "version",
                          version.status,
                        )}`}
                      >
                        {version.status}
                      </span>
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {version.isCurrent ? (
                    <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                      Current
                    </span>
                  ) : null}
                  <Link
                    href={`/preview/${version.projectId}`}
                    className="font-medium text-blue-600 hover:text-blue-800"
                  >
                    Preview
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        )}
        {researchUpdatedAt ? (
          <p className="mt-2 text-xs text-gray-400">
            Research last updated: {formatDate(researchUpdatedAt)}
          </p>
        ) : null}
        {research ? <ResearchSummary research={research} /> : null}
      </section>

      <DeploymentSection
        leadId={lead.leadId}
        deployments={deployments}
        onRefresh={onRefresh}
        hasCurrentVerifiedVersion={
          websiteVersions.some(
            (version) =>
              version.isCurrent &&
              version.buildStatus === "success" &&
              version.qaStatus === "pass",
          )
        }
      />

      <FollowUpSection key={lead.leadId} leadId={lead.leadId} status={followUpStatus} onStopped={onOutreachStopped} />

      <OutreachSafetySection
        key={lead.leadId + (followUpStatus.stop ? ":stopped" : ":active")}
        leadId={lead.leadId}
        businessName={lead.businessName}
        contactEmail={lead.contactDiscovery?.email ?? null}
        drafts={outreachDrafts}
        approvals={outreachApprovals}
        optOut={outreachOptOut}
        sends={outreachSends}
      />

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-md border border-gray-200 p-3">
          <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Jobs ({jobs.length})
          </h3>
          {jobs.length === 0 ? (
            <p className="text-sm text-gray-500">No jobs for this lead.</p>
          ) : (
            <ul className="divide-y divide-gray-100 text-sm">
              {jobs.map((job) => (
                <li key={job.id} className="flex items-center justify-between py-2">
                  <div>
                    <div className="font-medium text-gray-800">{job.type}</div>
                    <div className="text-xs text-gray-400">
                      {formatDate(job.createdAt)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-gray-500">
                      {job.progress}%
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(
                        job.status,
                      )}`}
                    >
                      {job.status}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-md border border-gray-200 p-3">
          <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Timeline ({activity.length})
          </h3>
          {activity.length === 0 ? (
            <p className="text-sm text-gray-500">No activity recorded.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {activity.map((item) => (
                <li key={item.id} className="flex items-baseline gap-3">
                  <span className="w-40 shrink-0 text-xs text-gray-400">
                    {formatDate(item.createdAt)}
                  </span>
                  <span className="font-medium text-gray-800">{item.action}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function deploymentStatusClass(status: string): string {
  switch (status) {
    case "ready":
      return "text-green-700 bg-green-50";
    case "failed":
      return "text-red-700 bg-red-50";
    case "cancelled":
      return "text-gray-600 bg-gray-100";
    case "deploying":
    case "building":
      return "text-blue-700 bg-blue-50";
    case "pending":
    case "validating":
    case "uploading":
      return "text-amber-700 bg-amber-50";
    default:
      return "text-gray-700 bg-gray-100";
  }
}

const ACTIVE_DEPLOYMENT_STATUSES = [
  "pending",
  "validating",
  "uploading",
  "building",
  "deploying",
];

function DeploymentSection({
  leadId,
  deployments,
  hasCurrentVerifiedVersion,
  onRefresh,
}: {
  leadId: string;
  deployments: DeploymentItem[];
  hasCurrentVerifiedVersion: boolean;
  onRefresh: () => void;
}) {
  const [providers, setProviders] = useState<
    Array<{ id: string; label: string; state: string; supportsCancel: boolean; isMock?: boolean }>
  >([]);
  const [selectedProvider, setSelectedProvider] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const activeCount = deployments.filter((d) =>
    ACTIVE_DEPLOYMENT_STATUSES.includes(d.status),
  ).length;

  useEffect(() => {
    let cancelled = false;
    const loadProviders = async () => {
      try {
        const response = await fetch("/api/admin/deployment/providers");
        if (cancelled) return;
        if (!response.ok) return;
        const data = (await response.json()) as {
          providers: Array<{ id: string; label: string; state: string; supportsCancel: boolean; isMock?: boolean }>;
        };
        setProviders(data.providers);
        setSelectedProvider((previous) => {
          if (previous) return previous;
          const configured =
            data.providers.find((p) => p.state === "connected") ??
            data.providers.find((p) => !p.isMock) ??
            data.providers[0];
          return configured?.id ?? "";
        });
      } catch {
        // Providers are non-critical; the deploy call will surface errors.
      }
    };
    void loadProviders();
    return () => {
      cancelled = true;
    };
  }, []);

  const deploy = async () => {
    if (!selectedProvider) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/admin/website-projects/${encodeURIComponent(leadId)}/deployments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: selectedProvider }),
        },
      );
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setNotice(data.error ?? "Deploy failed.");
      } else {
        onRefresh();
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Deploy failed.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (deploymentId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await fetch(
        `/api/admin/website-projects/${encodeURIComponent(leadId)}/deployments/${deploymentId}/cancel`,
        { method: "POST" },
      );
      onRefresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Cancel failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-md border border-gray-200 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
          Deployments ({deployments.length})
        </h3>
        <div className="flex items-center gap-2 text-sm">
          <select
            value={selectedProvider}
            onChange={(event) => setSelectedProvider(event.target.value)}
            disabled={busy}
            className="rounded-md border border-gray-300 px-2 py-1 text-sm text-gray-700"
          >
            {providers.length === 0 ? (
              <option value="">No providers</option>
            ) : (
              providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.label} ({provider.state})
                </option>
              ))
            )}
          </select>
          <button
            onClick={() => void deploy()}
            disabled={busy || activeCount > 0 || !selectedProvider || !hasCurrentVerifiedVersion}
            className="rounded-md bg-gray-900 px-3 py-1.5 font-medium text-gray-100 hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
            title={
              hasCurrentVerifiedVersion
                ? undefined
                : "A verified current version is required first."
            }
          >
            Deploy
          </button>
        </div>
      </div>

      {notice ? <p className="mb-2 text-sm text-red-600">{notice}</p> : null}
      {!hasCurrentVerifiedVersion ? (
        <p className="mb-2 text-xs text-gray-500">
          Deployment requires a current version with a passing build and QA.
        </p>
      ) : null}

      {activeCount > 0 ? (
        <button type="button" onClick={onRefresh}
          className="mb-2 rounded-md border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50">
          Refresh local deployment records
        </button>
      ) : null}
      {deployments.length === 0 ? (
        <p className="text-sm text-gray-500">No deployments for this lead yet.</p>
      ) : (
        <ul className="divide-y divide-gray-100 text-sm">
          {deployments.map((deployment) => (
            <li
              key={deployment.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <span className="min-w-0">
                <span className="font-medium text-gray-900">
                  {deployment.provider} · v{deployment.version}
                </span>{" "}
                <span className="text-xs text-gray-400">
                  · {formatDate(deployment.createdAt)}
                </span>
                <span className="flex flex-wrap gap-1 pt-1">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${deploymentStatusClass(
                      deployment.status,
                    )}`}
                  >
                    {deployment.status}
                  </span>
                  {deployment.deploymentUrl ? (
                    <a
                      href={deployment.deploymentUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                    >
                      Open URL
                    </a>
                  ) : null}
                </span>
                {deployment.failureReason ? (
                  <span className="mt-1 block text-xs text-red-600">
                    {deployment.failureReason}
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {ACTIVE_DEPLOYMENT_STATUSES.includes(deployment.status) && !deployment.confirmationRequired ? (
                  <button
                    onClick={() => void cancel(deployment.id)}
                    disabled={busy}
                    className="rounded-md border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                ) : null}
              </span>
              {deployment.confirmationRequired ? (
                <p className="w-full text-xs text-amber-800">
                  Hosting outcome needs confirmation. Checking does not release this deployment for
                  retry; after a matching check you can adopt the verified result or release the
                  verified attempt.
                </p>
              ) : null}
              {deployment.provider !== "mock" ? (
                <DeploymentProviderCheck
                  key={JSON.stringify([leadId, deployment.id, deployment.updatedAt])}
                  leadId={leadId}
                  deploymentId={deployment.id}
                  confirmationRequired={deployment.confirmationRequired}
                  onReconciled={onRefresh}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FollowUpSection({ leadId, status, onStopped }: {
  leadId: string;
  status: FollowUpStatus;
  onStopped: (status: FollowUpStatus) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function stop() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/history/leads/${encodeURIComponent(leadId)}/stop-outreach`, {
        method: "POST",
      });
      if (!response.ok) throw new Error("Could not stop outreach. Try refreshing and checking the state.");
      onStopped(await response.json() as FollowUpStatus);
      setConfirm(false);
    } catch {
      setError("Could not confirm that outreach was stopped. Refresh and check before trying again.");
    } finally {
      setBusy(false);
    }
  }

  const labels = { scheduled: "Draft scheduled", draft_prepared: "Draft prepared", sent: "Sent", cancelled: "Cancelled" };
  const reasons = { reply: "Verified reply", opt_out: "Opt-out", cancelled: "Stopped by operator", stopped: "Stopped" };
  return (
    <section className="rounded-md border border-gray-200 p-3 space-y-2 text-sm">
      <h3 className="font-semibold uppercase tracking-wide text-gray-500">Follow-up status</h3>
      {status.stop ? <p role="status">{reasons[status.stop.reason]} · {formatDate(status.stop.at)}</p>
        : <p>Scheduled steps prepare drafts for review. They do not send automatically.</p>}
      {status.steps.length ? (
        <ul className="space-y-1">
          {status.steps.map(step => (
            <li key={step.id}>Day {step.day}: {labels[step.state]} · Due {formatDate(step.dueAt)}</li>
          ))}
        </ul>
      ) : <p className="text-gray-500">No follow-up steps scheduled.</p>}
      {status.hasMore && <p className="text-gray-500">Showing the latest 20 steps.</p>}
      {!status.stop && (confirm ? (
        <div>
          <p>This blocks new sends and cancels scheduled follow-up steps for this lead. It cannot recall a send already in progress.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="rounded border border-red-300 px-3 py-2 text-red-700" disabled={busy} onClick={() => void stop()}>
              {busy ? "Stopping…" : "Confirm stop"}
            </button>
            <button type="button" className="rounded border px-3 py-2" disabled={busy} onClick={() => setConfirm(false)}>Keep outreach</button>
          </div>
        </div>
      ) : <button type="button" className="rounded border px-3 py-2" onClick={() => setConfirm(true)}>Stop outreach for this lead</button>)}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </section>
  );
}

function OutreachSafetySection({
  leadId,
  businessName,
  contactEmail,
  drafts,
  approvals,
  optOut,
  sends,
}: {
  leadId: string;
  businessName: string;
  contactEmail: string | null;
  drafts: OutreachDraftItem[];
  approvals: OutreachApprovalItem[];
  optOut: OutreachOptOutItem | null;
  sends: OutreachSendItem[];
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [sendStatus, setSendStatus] = useState<SendStatusPreview | null>(null);
  const [sendStatusLoading, setSendStatusLoading] = useState(false);
  const [showSendConfirm, setShowSendConfirm] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [sendNotice, setSendNotice] = useState<string | null>(null);

  const latestDraft = drafts[0] ?? null;
  const hasApproval =
    approvals.length > 0 && approvals[0].status === "valid";

  useEffect(() => {
    let cancelled = false;
    if (!latestDraft || optOut) {
      return;
    }
    const load = async () => {
      setSendStatusLoading(true);
      try {
        const response = await fetch(
          `/api/admin/outreach/send-status?prospectId=${encodeURIComponent(
            leadId,
          )}&draftId=${encodeURIComponent(latestDraft.id)}`,
        );
        if (cancelled) return;
        if (!response.ok) {
          setSendStatus(null);
          return;
        }
        const data = (await response.json()) as SendStatusPreview;
        setSendStatus(data);
      } catch {
        if (!cancelled) setSendStatus(null);
      } finally {
        if (!cancelled) setSendStatusLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [leadId, latestDraft, optOut, sends.length]);

  const approve = async (draftId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      if (!contactEmail) {
        setNotice("No verified contact email is available.");
        return;
      }
      const response = await fetch(
        "/api/admin/outreach/safety/approve",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            leadId,
            draftId,
            recipientEmail: contactEmail,
          }),
        },
      );
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setNotice(data.error ?? "Approval failed.");
      } else {
        window.location.reload();
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Approval failed.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (draftId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(
        "/api/admin/outreach/safety/revoke",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ draftId }),
        },
      );
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setNotice(data.error ?? "Revoke failed.");
      } else {
        window.location.reload();
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Revoke failed.");
    } finally {
      setBusy(false);
    }
  };

  const sendOneEmail = async () => {
    if (!latestDraft) return;
    setSendBusy(true);
    setSendNotice(null);
    try {
      const response = await fetch("/api/admin/outreach/send-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prospectId: leadId,
          draftId: latestDraft.id,
          confirm: true,
        }),
      });
      const data = (await response.json()) as {
        error?: string;
        code?: string;
        delivery?: { provider?: string; messageId?: string; status?: string };
      };
      if (!response.ok) {
        setSendNotice(
          `${data.error ?? "Send rejected by the safety chain."}${
            data.code ? ` (${data.code})` : ""
          }`,
        );
      } else {
        const provider = data.delivery?.provider ?? "resend";
        const messageId = data.delivery?.messageId ?? "n/a";
        const status = data.delivery?.status ?? "sent";
        setSendNotice(
          `Sent one email. Provider: ${provider} · status: ${status} · provider message id: ${messageId}. No second email will be sent for the same approved outreach.`,
        );
      }
      setShowSendConfirm(false);
    } catch (error) {
      setSendNotice(error instanceof Error ? error.message : "Send failed.");
    } finally {
      setSendBusy(false);
    }
  };

  return (
    <section className="rounded-md border border-gray-200 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
          Outreach Safety
        </h3>
        <div className="flex items-center gap-2">
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              optOut
                ? "bg-red-50 text-red-700"
                : drafts.length === 0
                  ? "bg-gray-100 text-gray-600"
                  : hasApproval
                    ? "bg-green-50 text-green-700"
                    : "bg-amber-50 text-amber-700"
            }`}
          >
            {optOut
              ? "Opted out"
              : drafts.length === 0
                ? "No draft"
                : hasApproval
                  ? "Approved"
                  : "Needs approval"}
          </span>
        </div>
      </div>

      {notice ? <p className="mb-2 text-sm text-red-600">{notice}</p> : null}

      {optOut ? (
        <p className="mb-2 text-xs text-red-700">
          This prospect has opted out ({optOut.signal}). Outreach is blocked.
        </p>
      ) : null}

      <div className="space-y-2 text-sm">
        <div>
          <span className="font-medium text-gray-700">Recipient: </span>
          {contactEmail ? (
            <span className="text-gray-800">{contactEmail} (verified)</span>
          ) : (
            <span className="text-red-600">No verified email</span>
          )}
        </div>

        {latestDraft ? (
          <div className="rounded-md bg-gray-50 p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium text-gray-900">
                  {latestDraft.subject ?? "(no subject)"}
                </div>
                <div className="flex flex-wrap gap-1 pt-1">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      latestDraft.status === "eligible"
                        ? "bg-green-50 text-green-700"
                        : latestDraft.status === "blocked"
                          ? "bg-red-50 text-red-700"
                          : "bg-amber-50 text-amber-700"
                    }`}
                  >
                    {latestDraft.status}
                  </span>
                  <span className="max-w-[200px] truncate rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
                    {latestDraft.contentHash.slice(0, 12)}
                  </span>
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                {latestDraft.status === "eligible" && !optOut ? (
                  hasApproval ? (
                    <button
                      onClick={() => void revoke(latestDraft.id)}
                      disabled={busy}
                      className="rounded-md border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Revoke
                    </button>
                  ) : (
                    <button
                      onClick={() => void approve(latestDraft.id)}
                      disabled={busy || !contactEmail}
                      className="rounded-md bg-gray-900 px-3 py-1 text-xs font-medium text-gray-100 hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Approve
                    </button>
                  )
                ) : null}
              </div>
            </div>
            <div className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs text-gray-600">
              {latestDraft.body}
            </div>
          </div>
        ) : (
          <p className="text-gray-500">No outreach drafts for this lead.</p>
        )}

        {latestDraft && !optOut ? (
          <div className="rounded-md border border-gray-200 p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs">
                <span className="font-medium text-gray-700">
                  Current safety status:{" "}
                </span>
                {sendStatusLoading ? (
                  <span className="text-gray-500">checking…</span>
                ) : sendStatus?.ready ? (
                  <span className="font-medium text-green-700">
                    Ready to send
                  </span>
                ) : (
                  <span className="text-amber-700">
                    {sendStatus?.blockedReason ?? "Not ready"}
                  </span>
                )}
                {sendStatus?.provider ? (
                  <span className="text-gray-500">
                    {" "}
                    · provider: {sendStatus.provider.id}
                    {sendStatus.provider.configured
                      ? " (configured)"
                      : " (not configured)"}
                  </span>
                ) : null}
              </div>
              <button
                onClick={() => setShowSendConfirm(true)}
                disabled={
                  sendBusy ||
                  !sendStatus?.ready ||
                  Boolean(sendStatus?.alreadySent)
                }
                className="rounded-md bg-red-700 px-3 py-1 text-xs font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-40"
                title={
                  !sendStatus?.ready
                    ? "The safety chain is not ready. Resolve the blocked reason above first."
                    : sendStatus?.alreadySent
                      ? "This exact outreach was already sent. Nothing else may be sent."
                      : "Sends exactly ONE real email to the verified recipient."
                }
              >
                Send ONE real email
              </button>
            </div>
            {sendNotice ? (
              <p className="mt-2 text-xs text-gray-700">{sendNotice}</p>
            ) : null}
          </div>
        ) : null}

        {drafts.length > 1 ? (
          <p className="text-xs text-gray-400">
            {drafts.length} drafts total; showing the latest.
          </p>
        ) : null}

        {sends.length > 0 ? (
          <div>
            <span className="font-medium text-gray-700">Send authorizations: </span>
            <span className="text-gray-600">{sends.length}</span>
          </div>
        ) : null}
      </div>

      {showSendConfirm && latestDraft ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-gray-900/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="send-one-title"
            aria-describedby="send-one-description"
            className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-xl sm:rounded-2xl"
          >
            <h2
              id="send-one-title"
              className="text-sm font-semibold text-red-800"
            >
              Send ONE real email
            </h2>
            <p
              id="send-one-description"
              className="mt-2 text-xs leading-relaxed text-gray-600"
            >
              This sends exactly one real email to one verified recipient,
              through the approved draft and the Resend provider. Nothing else
              is sent, scheduled or triggered.
            </p>

            <div className="mt-3 space-y-1 rounded-md bg-gray-50 p-3 text-xs text-gray-700">
              <div>
                <span className="font-medium text-gray-500">Prospect / business: </span>
                {businessName}
              </div>
              <div>
                <span className="font-medium text-gray-500">Recipient (verified): </span>
                {sendStatus?.recipientEmail ?? contactEmail ?? "—"}
              </div>
              <div>
                <span className="font-medium text-gray-500">Approved subject: </span>
                {latestDraft.subject ?? "(no subject)"}
              </div>
              <div>
                <span className="font-medium text-gray-500">Provider: </span>
                Resend{" "}
                {sendStatus?.provider.configured ? "" : "(not configured)"}
              </div>
              <div>
                <span className="font-medium text-gray-500">Safety status: </span>
                {sendStatus?.ready
                  ? "Ready — all gates pass"
                  : (sendStatus?.blockedReason ?? "Not ready")}
              </div>
              <div>
                <span className="font-medium text-gray-500">Content hash: </span>
                {latestDraft.contentHash.slice(0, 12)}
              </div>
            </div>

            <p className="mt-3 text-center text-[11px] text-gray-400 sm:text-left">
              The recipient, subject, body, from address, version and provider
              are read from approved server state; they cannot be edited here.
            </p>

            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                onClick={() => setShowSendConfirm(false)}
                disabled={sendBusy}
                className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => void sendOneEmail()}
                disabled={
                  sendBusy ||
                  !sendStatus?.ready ||
                  Boolean(sendStatus?.alreadySent)
                }
                className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {sendBusy ? "Sending…" : "Confirm & send one email"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function ResearchSummary({ research }: { research: unknown }) {
  const record =
    research && typeof research === "object"
      ? (research as Record<string, unknown>)
      : null;
  const title =
    record && typeof record.title === "string" ? record.title : null;
  const tagline =
    record && typeof record.tagline === "string" ? record.tagline : null;

  return (
    <div className="mt-3 rounded-md bg-gray-50 p-3 text-sm text-gray-700">
      {title ? (
        <div className="font-semibold text-gray-900">{title}</div>
      ) : null}
      {tagline ? <div className="mt-1 italic">{tagline}</div> : null}
      <details className="mt-2">
        <summary className="cursor-pointer text-xs font-medium text-gray-500">
          View research data
        </summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded bg-white p-2 text-xs text-gray-600">
          {JSON.stringify(record, null, 2)}
        </pre>
      </details>
    </div>
  );
}