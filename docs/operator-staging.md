# Operator staging and restart checklist

This app is a single-operator Next.js/Node service. Do not put it on static
hosting or on independent workers with different SQLite disks. Use Node 24,
one web process, HTTPS, a private SQLite WAL volume and a persistent generated
website workspace. Keep both volumes out of source control. Verify the host's
backup and the loss-of-volume recovery plan before accepting real leads.

1. Put ADMIN_USERNAME, ADMIN_PASSWORD and a separate random SESSION_SECRET
   of at least 32 bytes in the host's secret settings. Rotating the session
   secret revokes existing cookies. Keep the hostname behind an approved
   access control proxy for staging where possible. Do not put secrets in
   deployment logs or tech support chats.
2. Set absolute DATABASE_PATH and WORKSPACES_ROOT on mounted storage. Run
   `node scripts/operator-preflight.mjs` with the service's environment.
   This returns booleans and missing settings; it does not query a provider or
   prove that a mount is durable.
3. Install/build/start with `npm ci`, `npm run build`, `npm start`. In staging:
   Keep Gmail follow-ups disabled initially. Leave Resend credentials unset
   and do not configure candidate-site deployments until separately approved.
4. Verify signed-out access is denied. Test Product Sales using synthetic
   candidates, owner confirmation, one duplicate draft, and suppression.
   Restart the service with the same two mounts, sign back in, and verify the
   offer revisions, draft, suppression, and preview remain. Check that there
   were zero external sends or deployments. Restore a disposable backup.
5. Only after scope is approved, test the provider API from the staging host
   with synthetic or otherwise authorized data. Confirm outbound cost limits,
   consent/channel policy and provider dashboards. Verifying credential
   presence at step 2 is not a live test.

### Verify lead-level outreach stops

In History, open a synthetic lead with a follow-up sequence. A due step can
prepare a draft, never send automatically. Verify that a draft appears as
“Draft prepared” and a recorded delivery appears as “Sent.” Use **Stop
outreach for this lead**, confirm, and refresh. Future follow-up steps should
stay cancelled, the controlled send preflight should be blocked, and a second
lead should remain unchanged. A verified reply or recorded opt-out also stops
the sequence. This is persistent and cannot recall an email already being sent.
Perform the rehearsal with fixture records only; do not connect a real inbox
or send a message.

### Rehearse recovery into fresh paths

On Node 24, point these commands only at approved, private paths. The target
and its SQLite sidecars must not exist. The destination filesystem must support
hard links. Use an encrypted backup location separate from the app volume.

```sh
node scripts/sqlite-snapshot.mjs backup /private/live/app.sqlite /private/backup/pilot.sqlite
node scripts/sqlite-snapshot.mjs verify /private/backup/pilot.sqlite
node scripts/sqlite-snapshot.mjs restore /private/backup/pilot.sqlite /private/rehearsal/app.sqlite
```

The SQLite backup includes committed WAL changes, passes schema and integrity
checks before publication, and does not clobber an existing file. It is **not**
an encrypted archive, a copy of generated website files, or a backup of
secrets. Do not upload it to GitHub or a public artifact store. For one
recoverable app checkpoint: pause app/worker writes, take this snapshot and a
private copy of `WORKSPACES_ROOT`, record their pairing, then resume. Use the
host's secret manager separately if configuration needs to be recreated.

Start the rehearsal instance with its own restored `DATABASE_PATH` and copied
`WORKSPACES_ROOT`, outbound integrations disabled, and link access private.
Confirm a previously recorded lead, offer revision, historical draft and stop
state before considering failover. Never restore over the running app's path;
if verification fails, keep the originals and do not switch service traffic.
After a filesystem error, do not assume a target was published or absent: verify
it in isolation or choose a fresh target for the next attempt.

### Check the draft-only follow-up worker

With the runner intentionally enabled in approved staging, keep its random
bearer secret in the host's secret manager (32–500 bytes). The scheduled
`POST /api/internal/followups` reconciles inbox replies **before** writing
pending-review drafts. There is no automatic transport. Two invocations
sharing the same SQLite file cannot hold the lease at once. The provider
work has a 90-second deadline; the lease expires after two minutes. An old
run cannot write drafts after another invocation takes over.

The owner-only `GET /api/admin/outreach/followup-status` exposes just the
gate, timing, last outcome and draft count; no tokens, mail content, or
provider errors. A stale run may be retried by the next already-authorized
scheduler invocation. Review existing drafts before intervening. Treat
partial or failed reply reconciliation as blocked, never as “no replies.”
Keep the runner disabled while testing backup/restore and use mocked Gmail
for synthetic worker checks.

### Rehearse archived replies without a live mailbox

The runner only obtains OAuth when it has an active sequence. It checks
verified RFC Message-ID bindings for the initial and delivered follow-up
messages and includes other verified outbound messages for that same lead.
It scans Gmail metadata (sender and In-Reply-To headers only) from one day
before the earliest relevant outbound registration. The query includes
archived mail and requests Spam/Trash coverage with drafts excluded. See
[the Gmail API message listing guide](https://developers.google.com/workspace/gmail/api/guides/list-messages)
and [filter date semantics](https://developers.google.com/workspace/gmail/api/guides/filtering).
A reply must still match the verified outbound ID and recipient exactly.

With fixture mail, return an archived reply to the first follow-up and
verify the sequence stops. A second unreplied fixture can produce a draft,
not a send. A missing binding, changed outbound coverage, failed metadata
request, runner deadline, or incomplete three-page scan blocks drafting.
Keep the runner disabled for an unverified or busy inbox, and investigate
a blocked run privately rather than widening limits or trusting a partial
scan. Actual mailbox access, delivery bindings, and Gmail indexing were
not validated by this rehearsal.

In **History**, the **Scheduled follow-up drafts** card shows whether the
scheduler is enabled, if a run is active or expired, and the last result.
**Refresh follow-up status** only reloads the snapshot. It does not start
a worker, change the scheduler flag or send mail. A successful run with no
new drafts is shown separately from a blocked scan or an unavailable
status. Keep troubleshooting within the operator logs.

### Campaign execution after a restart

The campaign execute endpoint claims a campaign atomically in SQLite. An
active execution remains exclusive even when buried in job history or
when another server process opens the same database. A local cooperative
stop releases the claim only after the current unit settles.

Opening the Jobs page or restarting a process does **not** clear an
ambiguous campaign run. If a worker disappeared during a deployment, do
not retry it or change the database manually. Stop the campaign, preserve
the database and inspect the existing job, deployment record and provider
receipt before deciding how to recover. A controlled reconciliation flow
is still needed to release an orphaned active campaign safely. This change
does not add automatic retries, send email, or verify any live provider.

In **History**, select a campaign and use **Refresh campaign status** to check
its execution guard. A live worker renews a database signal every 15 seconds.
A missing signal (including legacy jobs), a signal at least 45 seconds old,
or multiple active records means **Worker status needs review**. Both recent
and uncertain records block a second execution. Refreshing status is
read-only; it never releases the guard, retries work, or contacts a provider.
A signal is not a deployment receipt or proof a provider call completed.

### Unconfirmed website submissions

Once a non-mock deployment reaches upload, local timeout, interruption
or cancellation is not evidence the provider rejected the submission.
The existing record holds the site's deployment slot and blocks another
submit. The app records the provider run ID as soon as it receives one,
before querying status. Only a matching ready receipt with a published URL
completes the normal flow. A rejected connection before upload can still
settle without holding the site.

If History says provider reconciliation is required, inspect the exact
existing attempt and provider receipt; do not start a replacement or
edit the database. The read-only status route requires a known run ID to
check the provider. No run ID means the app cannot verify whether the
provider accepted it. This slice adds a hold, not a manual mechanism
to adopt an existing deployment or release a verified abandoned attempt.

The read-only provider check now compares the returned deployment ID
against the persisted ID. It distinguishes absent credentials, missing
references, unreachable providers, mismatched receipts, and a local
record that changed during the request. A matching receipt is a
point-in-time observation: it never changes deployment state, stores the
provider URL, clears the hold or submits anything. Cloudflare lookups
require both the stored deployment ID and project reference. Mock
deployments report local state without advancing their simulated run.
