"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  describeFollowUpResult,
  describeFollowUpRunner,
  type FollowUpRunnerSnapshot,
} from "@/lib/outreach-safety/follow-up-runner-summary";

const tones = {
  warning: "bg-amber-50 text-amber-800",
  neutral: "bg-gray-100 text-gray-800",
  active: "bg-blue-50 text-blue-800",
};

function Timestamp({ iso }: { iso: string | null | undefined }) {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  return <time dateTime={iso}>{new Date(iso).toISOString().slice(0, 19).replace("T", " ")} UTC</time>;
}

export default function FollowUpRunnerPanel({ snapshot }: { snapshot: FollowUpRunnerSnapshot | null }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const summary = describeFollowUpRunner(snapshot);

  return (
    <section aria-labelledby="follow-up-runner" className="mx-auto max-w-7xl px-4 pt-6">
      <div className="rounded-lg border border-gray-200 bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="follow-up-runner" className="font-semibold text-gray-900">Scheduled follow-up drafts</h2>
            <p className="mt-1 text-sm text-gray-600">Creates drafts for review. Never sends email.</p>
          </div>
          <button
            type="button"
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-60"
            onClick={() => startRefresh(() => router.refresh())}
            disabled={refreshing}
          >
            {refreshing ? "Refreshing follow-up status…" : "Refresh follow-up status"}
          </button>
        </div>
        <div className="mt-3 space-y-2 text-sm" aria-live="polite" aria-busy={refreshing}>
          <p>
            <span className={`inline-block rounded-full px-2.5 py-1 font-medium ${tones[summary.tone]}`}>{summary.label}</span>
          </p>
          <p className="text-gray-700">{summary.detail}</p>
          {snapshot && (
            <dl className="flex flex-wrap gap-x-6 gap-y-3 text-gray-700">
              {snapshot.state === "running" && snapshot.startedAt && (
                <div>
                  <dt className="font-medium text-gray-900">Current run started</dt>
                  <dd><Timestamp iso={snapshot.startedAt} /></dd>
                </div>
              )}
              <div>
                <dt className="font-medium text-gray-900">Last recorded result</dt>
                <dd>
                  {describeFollowUpResult(snapshot.lastResult)}
                  {snapshot.lastResult?.finishedAt && <> · <Timestamp iso={snapshot.lastResult.finishedAt} /></>}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </div>
    </section>
  );
}
