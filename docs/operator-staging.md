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
2. Set absolute DATABASE_PATH and WORKSPACES_ROOT on mounted storage outside
   the application checkout. Use sibling locations, for example
   `/private/client-finder/app.sqlite` and `/private/client-finder/workspaces`.
   Do not use symlinks for the directory, database or SQLite sidecars. Run
   `node scripts/operator-preflight.mjs` as the app user with its environment.
   It detects overlapping paths, a checkout used as storage, links and
   non-file database paths without creating resources or echoing settings.
   It does not query a provider or prove that the mount is durable.
3. Install/build/start with `npm ci`, `npm run build`, `npm start`. In staging:
   For the first offline staging pass, run
   `node scripts/operator-preflight.mjs --offline` with the same environment
   the server will inherit. The check rejects runtime `.env` files, live
   provider settings, and enabled follow-ups or email transport. Keep
   credentials out of this pass and use an outbound deny rule as well;
   the check is not a network sandbox and cannot inspect a different
   process. Use the synthetic pilot below to exercise mocked discovery.
4. Verify signed-out access is denied, and that your edge does not cache
   account redirects, API denials, or signed-in lead history. The local
   rehearsal checks the app's response headers, not your host's edge. For an approved, explicitly named HTTPS staging hostname, run `ACF_STAGING_ORIGIN=https://finder-staging.example.test node scripts/operator-edge-check.mjs`. It sends anonymous GETs only, never follows redirects or prints bodies, and checks uncacheable history sign-in and API denials. This does not prove hosted durability or authenticated privacy.
   Test Product Sales using synthetic
   candidates, owner confirmation, one duplicate draft, and suppression.
   Restart the service with the same two mounts, sign back in, and verify the
   offer revisions, draft, suppression, and preview remain. Check that there
   were zero external sends or deployments. Restore a disposable backup.
5. Only after scope is approved, test the provider API from the staging host
   with synthetic or otherwise authorized data. Confirm outbound cost limits,
   consent/channel policy and provider dashboards. Verifying credential
   presence at step 2 is not a live test.

### Run the synthetic production pilot

In a clean checkout **without any `.env` files**, build the app and then run
`node scripts/pilot-smoke.mjs`. It starts the built production server on
loopback with a new temporary database and synthetic Places responses, then
stops it, backs up and verifies both data paths, restores into new paths, then starts the restored copy. It checks review, offer
revision, deduplicated drafts, lead-wide suppression, durable outreach stop,
synthetic payment/refund and opportunity stage updates, and private preview
access. It also asserts that no send was recorded and that the only
deployment record is the Website Rebuild hold that is adopted from a mocked
Vercel ready receipt; the forged observation is rejected. The command is part
of regression CI. This is a local HTTP
rehearsal, not confirmation of real Places, hosted storage, email or hosting.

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

The SQLite-only command captures committed WAL changes without clobbering
a target. For full preview recovery use the paired bundle below instead.

Stop all app and worker writes before taking a paired checkpoint. Verify
that `WORKSPACES_ROOT` is the dedicated generated-website directory, not
the database's parent. Use an encrypted private backup volume and a fresh
target directory whose parent already exists. Do not back up configuration
secrets in the bundle. On Node 24:

```sh
node scripts/recovery-bundle.mjs backup /private/live/app.sqlite /private/live/workspaces /private/backup/pilot
node scripts/recovery-bundle.mjs verify /private/backup/pilot
node scripts/recovery-bundle.mjs restore /private/backup/pilot /private/rehearsal/pilot
```

The bundle checks SQLite integrity and verifies a digest for every workspace
file, plus an index for each previously verified workspace-backed preview.
It refuses symlinks, multiply linked files, unexpected top-level files and
existing targets. The manifest detects accidental changes; it does not
encrypt or authenticate an untrusted backup. Keep both the bundle and its
temporary/partial outputs private. An interrupted backup may leave a new
partial directory. Never use it without a successful verification; retry
into a new location.

Start the rehearsal instance with `DATABASE_PATH` set to the restored
`app.sqlite` and `WORKSPACES_ROOT` to its `workspaces` directory,
with outbound integrations disabled and link access private. Confirm a
previously recorded lead, offer revision, historical draft and stop state.
Open a restored preview signed in, check its styling and interaction, and
confirm its direct assets are denied signed out. Never start the app on the
verified backup itself or restore over a running instance. Once the
rehearsal starts writing, its copy no longer matches the backup manifest.
Use the host's secret manager separately for configuration.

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
is available for this: in **History**, select the stopped campaign and use
**Release orphaned execution claim**. The server re-reads every active
execution claim inside one transaction and releases only claims whose
signal is provably stale (at least 45 seconds old) or absent on a row
untouched for that window; a recent, unreadable or concurrently renewed
signal keeps the state blocked and returns the claim evidence (job ID,
reason, heartbeat age) without changing anything. Every release is
audited in Activity with the operator identity and released job IDs, and
never starts, retries, sends email or contacts a provider.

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
provider accepted it, so that attempt stays blocked and the evidence
required for resolution (the persisted run ID from the hosting dashboard)
is shown with the record.

A matching check now also enables a controlled settlement: **Adopt
verified result** applies only to a verified ready receipt and settles the
record to ready with the published HTTPS URL; **Release verified attempt**
applies only to a verified terminal failed or cancelled receipt and
releases the hold without adopting anything. The server re-validates the
observation against the persisted run ID and the record version that was
inspected, inside one transaction; a mismatched run ID, an in-progress or
unreachable provider status, a record that changed during review, or a
missing run ID keeps the hold in place and returns the required evidence.
Both actions are audited in Activity with the operator identity, never
call a provider, never submit again, and never clear the record's
submission fence.

The read-only provider check now compares the returned deployment ID
against the persisted ID. It distinguishes absent credentials, missing
references, unreachable providers, mismatched receipts, and a local
record that changed during the request. A matching receipt is a
point-in-time observation: it never changes deployment state, stores the
provider URL, clears the hold or submits anything. Cloudflare lookups
require both the stored deployment ID and project reference. Mock
deployments report local state without advancing their simulated run.

### Container option for isolated staging

Build with `docker build -t client-finder-staging .`. Run one replica under the included non-root user, with HTTPS terminated at your approved staging edge. Mount a private persistent volume outside `/app`; make it writable by UID 1000 and create its dedicated `workspaces` directory. Set `DATABASE_PATH=/private/app.sqlite`, `WORKSPACES_ROOT=/private/workspaces`, and configure the app secrets via the host. Start with `ACF_PILOT_OFFLINE=1` to reject provider credentials and enabled transport. Container CI checks strict startup and signed-out denial, not provider access, hosted volume durability or production readiness.

### Offline rehearsal (Prompt 6, local loopback)

Rehearsed on Node 24.24.0 with a single production process (`next start`), a
temporary private SQLite database and a dedicated empty workspaces directory
under a private path outside the checkout. All commands used the committed
scripts; no provider credentials, follow-up runner or email transport were
enabled, and the machine was offline for provider access.

- `node scripts/operator-preflight.mjs --offline` → `ok: true`, no issues.
  The preflight enforces Node ≥ 24 by code (runtime Node 24.24.0 was used).
- Production build under Node 24 succeeded; `next start` booted on loopback.
- Signed-out behavior on the live server: `GET /history` → `307` to
  `/login?next=%2Fhistory`; `GET /api/admin/history/campaigns`,
  `/api/product-sales`, `/api/admin/outreach/followup-status` → `401` with
  `{"error":"Unauthorized"}`; every response carried
  `Cache-Control: private, no-store`.
- Sign-in with synthetic operator credentials → `200`; signed-in
  `/api/admin/history/campaigns` → `200` with
  `private, no-store`.
- Controlled restart: after stopping and restarting the process with the
  same two mounts, the persisted SQLite row (admin login limiter) and all
  guards were unchanged, and sign-in still worked.
- Paired recovery bundle: `recovery-bundle.mjs backup` → `verify` →
  `restore` into fresh paths all returned `ok: true`; the restored copy was
  started on another port with the restored paths, kept the
  signed-out denials and cache-control headers, and accepted the same sign-in.
- HTTPS origin gate (`operator-edge-check.mjs` `stagingOrigin`): now also
  rejects an explicit port such as `:443` (a regression test was added for
  it). Hosted edge checks remain **blocked** until an approved HTTPS
  staging hostname is named.

### Staging options, proposed configuration and expected costs

Compare against these criteria: single web process; Node 24; private
SQLite volume; dedicated `workspaces` directory; no symlinks; HTTPS at an
approved access-control edge; backup via the recovery bundle; secret
management outside the app; zero accidental live provider access in the
offline pass.

| Option | Persistent mounts | Node 24 | Access controls | Expected cost |
| --- | --- | --- | --- | --- |
| Current machine (offline only) | home directory paths | already installed | loopback only | $0 |
| One VM on Oracle Cloud Always Free (ARM) | two private volumes (DB + workspaces) | install Node 24 | approved access-control proxy | ~$0 (within Always Free) |
| One small VPS (Hetzner CX22 ≈ €4.40/mo, DigitalOcean droplet ≈ $6/mo) | two persistent volumes | install Node 24 | SSH + approved proxy | ~€5.28/mo–$6/mo |
| Managed container (Fly.io free allowance, Render free tier) | usually no private mounts | Node 24 image | provider isolation | $0 in free tier, but volume/cost limits |

**Proposed configuration (to be approved before any hosting):** one small
VPS (Hetzner CX22-class) or the Oracle Always Free VM, one container replica
under the included non-root user, HTTPS terminated at a named
`https://<something>-staging.<domain>` host with an approved access-control
proxy, two private volumes (SQLite at `/private/app.sqlite`,
`WORKSPACES_ROOT=/private/workspaces`), backup on a separate encrypted
volume, secrets in the host secret manager. The exact host, domain and volume
sizes remain to be chosen by Bhushan before provisioning.

### Rollback procedure

1. Keep the last verified recovery bundle (for example
   `$REH/backup/pilot-1`) and its verification output.
2. Stop the staging instance first.
3. Restore into a fresh path:
   `node scripts/recovery-bundle.mjs restore <bundle> <fresh-root>`
4. Start the instance with `DATABASE_PATH` pointing at the restored
   `app.sqlite` and `WORKSPACES_ROOT` at the restored `workspaces`
   directory.
5. Verify sign-in, signed-out denials and the previously persisted state.
Never restore over a running instance, and never use an unverified backup.

### Approval request

Bhushan to approve a **named HTTPS staging hostname** (for example
`https://finder-staging.example.test`) before any hosted action: then run
`ACF_STAGING_ORIGIN=https://finder-staging.example.test node
scripts/operator-edge-check.mjs`, enable the follow-up runner with its
bearer secret, and test one bounded Places query and the agreed AI
provider request with explicit cost caps. No hosted action has been
performed; all rehearsals above were loopback and local only.

### Prompt 7 staging validation — scope record and blockers

No hosted action has been executed. Per the prompt, only separately approved
scopes may run; all unapproved checks stay pending.

| Scope | Status | Evidence / blocker |
| --- | --- | --- |
| Offline staging checklist on a named private HTTPS host (synthetic data, persistent mounts, providers disabled, zero external effects) | BLOCKED | `operator-edge-check.mjs` requires an explicit HTTPS origin matching `stagingOrigin` (validates `https://…staging…`, no port, no credentials). No approved hostname has been named. The script correctly reports `BLOCKED: staging hostname or read-only response was invalid.` when `ACF_STAGING_ORIGIN` is unset or invalid. |
| Authenticated behavior and restart/restore on the approved host | BLOCKED (same missing origin approval) | Signed-out denials and `private, no-store` headers were verified offline against the loopback production server; the hosted edge check remains to run at the approved origin. |
| One bounded Places query (existing authorized credentials, approved inputs, documented quota, explicit cost cap) | PENDING | Requires separately approved scopes and credentials. |
| Agreed AI provider request (bounded, cost-capped) | PENDING | Requires separately approved scopes and credentials. |
| Gmail test (owner-controlled recipient, exact authorized action, reply matching and stop behavior) | PENDING | Requires separately approved scopes and a controlled test. |
| Website hosting integration (disposable test site only if independently approved) | PENDING | Requires separately approved scopes and a disposable site. |
| Automated delivery | Disabled | No email transport configured in any rehearsal; follow-up runner disabled in all offline runs. |
| Cost / remaining limits | Not measured | No live provider call has been made; no cost is attributable. |

Remaining limits: the hosted edge check, the bounded Places query, the
bounded AI provider request and any Gmail or website hosting integration
all require Bhushan's separate approval with explicit scopes and cost caps.

### Reproducible staging launch configuration

One process, Node 24 (or the existing Dockerfile), private persistent SQLite
database and dedicated workspaces directory. Commands below assume the paths
`/private/client-finder/app.sqlite`, `/private/client-finder/workspaces` and
`/private/client-finder/backup` (replace with the operator's actual private
paths; the database and sidecars must not exist yet).

```sh
# 1. Prepare the private directories (backup/ may be pre-created)
mkdir -p /private/client-finder/workspaces /private/client-finder/backup
# 2. Offline preflight with the server environment (no .env, no live provider settings)
env ADMIN_USERNAME='<operator>' ADMIN_PASSWORD='<password>' \
  SESSION_SECRET='<random >= 32 bytes>' \
  DATABASE_PATH=/private/client-finder/app.sqlite \
  WORKSPACES_ROOT=/private/client-finder/workspaces \
  node scripts/operator-preflight.mjs --offline
# 3. Install, build and start (Node 24)
npm ci --legacy-peer-deps
npm run build
env ADMIN_USERNAME='<operator>' ADMIN_PASSWORD='<password>' \
  SESSION_SECRET='<random >= 32 bytes>' \
  DATABASE_PATH=/private/client-finder/app.sqlite \
  WORKSPACES_ROOT=/private/client-finder/workspaces \
  node node_modules/next/dist/bin/next start
# 4. HTTPS edge check (only with the approved origin, e.g.
#    ACF_STAGING_ORIGIN=https://finder-staging.example.test)
node scripts/operator-edge-check.mjs
# 5. Backup/verify/restore with all app and worker writes stopped
node scripts/recovery-bundle.mjs backup /private/client-finder/app.sqlite /private/client-finder/workspaces /private/client-finder/backup/pilot
node scripts/recovery-bundle.mjs verify /private/client-finder/backup/pilot
node scripts/recovery-bundle.mjs restore /private/client-finder/backup/pilot /private/client-finder/restore/pilot
```

Docker alternative: `docker build -t client-finder-staging .`, run one replica
under the included non-root user, mount a private persistent volume outside
`/app`, create its dedicated `workspaces` directory, set
`DATABASE_PATH=/private/app.sqlite`, `WORKSPACES_ROOT=/private/workspaces`,
and start with `ACF_PILOT_OFFLINE=1`.

### Prompt 9 — isolated free-first staging instance (prepared; hosted validation BLOCKED)

No staging host has been provisioned and no hosted action has been executed.
The exact free-first setup is prepared here; it becomes runnable only after
Bhushan approves a named HTTPS staging origin.

Target choice (free-first): one Oracle Cloud Always Free VM (ARM) with a
single Docker container replica, using the existing `Dockerfile`
(`docker build -t client-finder-staging .` and one `docker run`). Alternatives
are a current machine (loopback only, not hosted) or a paid VPS; a paid VPS
is not free-first. The app is single-process by design; "one replica" means
exactly one web process.

Isolation requirements (all mandatory; none are met by reusing Mapple's
environment or production data):

- Node 24 (the `node:24-bookworm-slim` images provide it).
- One web process; HTTPS terminated at an approved access-control proxy.
- Persistent private SQLite at `DATABASE_PATH=/private/client-finder/app.sqlite`
  and dedicated `WORKSPACES_ROOT=/private/client-finder/workspaces`, both
  outside the checkout, on a private volume; no symlinks; the database and
  its sidecars must not exist yet.
- Strong synthetic admin credentials, generated fresh for the staging
  instance (never reuse production credentials): `ADMIN_USERNAME` is a
  fixed synthetic operator name, `ADMIN_PASSWORD` comes from
  `openssl rand -base64 24`, and `SESSION_SECRET` from
  `openssl rand -base64 48` (at least 32 bytes).
- Start with `ACF_PILOT_OFFLINE=1` so the preflight rejects live provider
  credentials and enabled transport. No Google Places, Gemini, Gmail/Resend,
  follow-up runner, hosting provider credentials, or automated delivery may
  be configured in this pass.

Exact launch (mount only the dedicated staging data directory):

```sh
# 1. Create the private storage outside any checkout
# Own only the dedicated staging directory, not /private itself.
sudo install -d -o 1000 -g 1000 -m 0700 /private/client-finder
sudo install -d -o 1000 -g 1000 -m 0700 /private/client-finder/workspaces /private/client-finder/backup
# 2. Generate synthetic secrets
ADMIN_PASSWORD="$(openssl rand -base64 24)"
SESSION_SECRET="$(openssl rand -base64 48)"
# 3. Build the container image (Node 24)
docker build -t client-finder-staging .
# 4. Mount only this isolated staging directory, not other /private data.
docker run -d --name acf-staging -v /private/client-finder:/private/client-finder \
  -e ADMIN_USERNAME='synthetic-operator' \
  -e ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  -e SESSION_SECRET="$SESSION_SECRET" \
  -e DATABASE_PATH=/private/client-finder/app.sqlite \
  -e WORKSPACES_ROOT=/private/client-finder/workspaces \
  -e ACF_PILOT_OFFLINE=1 \
  client-finder-staging
```

The offline preflight must pass with this environment before the container
starts (`node scripts/operator-preflight.mjs --offline`), and the hosted
edge check can only run after a named HTTPS staging origin is approved.


### One-shot provider connectivity checks (operator-only)

Run these from a separate exact candidate checkout with no production data.
The default command performs no network access and prints only booleans:

```sh
node scripts/operator-provider-check.mjs --status
```

Before the Places or Gemini probes, confirm the selected account and model
have sufficient remaining free quota in their dashboards; set quota limits
where supported and use isolated, least-privileged authorized credentials.
A confirmation variable is an operator assertion, not a provider billing
guarantee. Do not proceed when cost or entitlement is uncertain. A Places
probe uses the app's Enterprise-triggering field mask (including website,
phone and rating), one page, and requests one result; it prints only the
count and whether the configured cap limited coverage. Use the credential
in a private shell environment, not Git, chat, or terminal history.

```sh
# Only after verifying remaining free Text Search Enterprise allowance.
ACF_PROBE_CONFIRM_FREE_PLACES=YES GOOGLE_PLACES_MAX_PAGES=1 node scripts/operator-provider-check.mjs --places

# Set GEMINI_MODEL to a specific model with confirmed free quota; unset
# GEMINI_FALLBACK_MODELS first. The prompt is synthetic, max output 128 tokens.
ACF_PROBE_CONFIRM_FREE_GEMINI=YES node scripts/operator-provider-check.mjs --gemini
```

These are one-request adapter connectivity probes, not production workflow
verification. Neither creates leads, sends email, deploys websites, nor
writes data; failures are not automatically retried. Do not run them with
ACF_PILOT_OFFLINE=1. Gmail/reply delivery and disposable hosting remain
separate operator-approved tests; no external side effects are authorized
by the connectivity script.
