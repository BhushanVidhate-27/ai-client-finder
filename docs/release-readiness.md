# Release readiness — AI Client Finder

Branch: `sprint/prompt-8-release-readiness`
Release code head: `de878c6` (this document is the final commit on the branch).

## Exact commit chain

- `b461b9a` — feat: finish campaign restart and deploy-attempt reconciliation with signed receipts
- `14e2dae` — test: close follow-up restart, timeout and lease regression gaps
- `e392191` — fix: enforce no-store on history and status handlers with signed-session regression tests
- `24a85ac` — docs: record Prompt 7 staging validation scope and blockers
- `de878c6` — feat: extend synthetic pilot with stage updates, transactions and deployment receipt adoption
- (this commit) — docs: release readiness record

## Completed fixes in this release

- Prompt 4: minimal authenticated, auditable operator reconciliation for orphaned campaign claims and deployment holds; deployment settle actions accept only server-signed, short-lived (60 s TTL) HMAC receipts bound to the exact deployment, run ID, status, URL and record version; browser-supplied status/URL fields are never accepted; forged, expired, foreign or tampered observations are rejected with `requiresReview: true`.
- Prompt 5: follow-up/privacy regression tests (restart persistence of replies, opt-outs and review drafts; aborted/timed-out cycles; retry idempotency; lease loss mid-run; no mail sent); defense-in-depth `Cache-Control: private, no-store` on handlers that previously relied on the proxy (history campaign list, send-status all statuses, campaign detail 404, lead detail 404, campaign reconcile 403/404, stop-outreach 403/404); new signed-session (real cookie) regression tests for history, preview assets, status routes and CSRF-gated mutations; fixed lint errors in the receipt tests; removed an unused import.
- Prompt 6: README rewritten for project-specific setup; operator-staging.md gained the offline rehearsal evidence, a reproducible staging launch configuration, staging options/costs comparison, rollback procedure and approval request.
- Prompt 7: scope record for the staging validation (hosted checks blocked pending approval).
- Prompt 8 pilot extensions (`scripts/pilot-smoke.mjs`): Print Fast now also advances an opportunity stage and records a synthetic payment + refund; Website Rebuild now seeds a held deployment, runs the read-only provider status (mocked Vercel ready receipt), rejects a forged reconcile observation (409), and adopts the verified result through the signed receipt (record settles to `ready` with the published URL). The pilot still records zero sends and no real provider calls.

## Verification loop (offline, final committed tree)

| Check | Result |
| --- | --- |
| `git diff --check` | clean |
| `npm run lint` | 0 problems |
| `npx next typegen` | ok |
| `npx tsc --noEmit` | ok |
| `npm test` | 886/886 (60 files) |
| `npm run build` | ok |
| `node scripts/operator-preflight.mjs --offline` | `ok: true`, no issues, no live provider settings |
| `node scripts/pilot-smoke.mjs` | passed; new assertions for stage, transaction, mocked Vercel status, forged rejection and adopted deployment; zero sends |

Offline evidence: signed-out denials, `private, no-store` cache-control, sign-in, controlled restart, recovery-bundle backup/verify/restore, and the loopback production server were all exercised locally.

Security audit: performed via targeted greps and the existing test suite (the subagent-based audit could not run because the model provider quota was exhausted; no findings were inferred from unavailable subagent reports). Proxy `src/proxy.ts` stamps `private, no-store` on matched responses; mutating API routes require auth (cookie session) and the proxy requires same-origin `Origin` for non-GET `/api/*`; no route returns env secrets; preview routes enforce workspace path safety and `private, no-store`; the signed observation receipt flow is covered by tests including forgery/expiry/foreign-deployment rejection.

## Go/no-go matrix

| Gate | Status |
| --- | --- |
| Offline code-level gates (typecheck, lint, tests, build, preflight --offline, pilot-smoke) | GO (all pass) |
| Signed-receipt forgery/expiry/foreign rejection | GO (tests present; pilot asserts forged reconcile → 409) |
| Auth + no-store regression (history, preview assets, status routes) | GO (tests present) |
| Restart persistence and recovery bundle | GO (pilot + recovery bundle verified) |
| Hosted edge check at an approved HTTPS origin | BLOCKED (no approved hostname yet) |
| One bounded Places query (live) | BLOCKED (needs separate approval) |
| One bounded AI provider request (live) | BLOCKED (needs separate approval) |
| Owner-controlled Gmail/Resend verification | BLOCKED (needs separate approval) |
| One disposable website hosting test | BLOCKED (needs separate approval) |
| Automated delivery | Disabled (by design; no Resend key in any rehearsal) |

## Staging deployment/recovery procedure

See `docs/operator-staging.md` — "Reproducible staging launch configuration",
"Rehearse recovery into fresh paths" and "Rollback procedure". In short:
private `DATABASE_PATH` and `WORKSPACES_ROOT` outside the checkout; run
`node scripts/operator-preflight.mjs --offline` for the offline pass;
start one production process with Node 24; HTTPS terminated at the approved
edge; back up with `node scripts/recovery-bundle.mjs backup …`,
`verify`, and `restore` into fresh paths with all writes stopped.

## Provider approvals still needed

A. Approved offline-mode hosted edge and authenticated restart/restore (named HTTPS origin).
B. One bounded Places query (existing authorized credentials, approved inputs, documented quota, explicit cost cap).
C. One bounded AI provider request (explicit cost cap).
D. Owner-controlled Gmail/Resend verification (single controlled recipient).
E. One disposable website hosting test (disposable test site only if separately approved).

A blank or unapproved scope must remain BLOCKED; nothing here implies approval from available credentials or mock success.

## Rollback steps

1. Stop the staging instance (all writes stopped).
2. `node scripts/recovery-bundle.mjs verify <last-verified-bundle>`
3. `node scripts/recovery-bundle.mjs restore <last-verified-bundle> <fresh-root>`
4. Start the instance with the restored `app.sqlite` and `workspaces`
   paths. Never restore over a running instance.

## Smallest next action

Bhushan to (1) name an approved HTTPS staging hostname so
`ACF_STAGING_ORIGIN=https://<something>-staging.<domain> node
scripts/operator-edge-check.mjs` can run, and (2) separately approve the
live scopes B–E with exact inputs and cost ceilings.
