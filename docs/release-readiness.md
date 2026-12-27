# Release readiness — AI Client Finder

Branch: `sprint/prompt-9-hosted-validation`
Release code head: `03b5e7a` (this document is the final commit on the branch).

## Exact commit chain

- `b461b9a` — feat: finish campaign restart and deploy-attempt reconciliation with signed receipts
- `14e2dae` — test: close follow-up restart, timeout and lease regression gaps
- `e392191` — fix: enforce no-store on history and status handlers with signed-session regression tests
- `24a85ac` — docs: record Prompt 7 staging validation scope and blockers
- `de878c6` — feat: extend synthetic pilot with stage updates, transactions and deployment receipt adoption
- `ff8906c` — docs: add release readiness record (Prompt 8)
- `03b5e7a` — fix: correct synthetic pilot summary message
- (this commit) — docs: prepare Prompt 9 staging instance and update release readiness

## Completed fixes in this release

- Prompt 4: minimal authenticated, auditable operator reconciliation for orphaned campaign claims and deployment holds; deployment settle actions accept only server-signed, short-lived (60 s TTL) HMAC receipts bound to the exact deployment, run ID, status, URL and record version; browser-supplied status/URL fields are never accepted; forged, expired, foreign or tampered observations are rejected with `requiresReview: true`.
- Prompt 5: follow-up/privacy regression tests (restart persistence of replies, opt-outs and review drafts; aborted/timed-out cycles; retry idempotency; lease loss mid-run; no mail sent); defense-in-depth `Cache-Control: private, no-store` on handlers that previously relied on the proxy (history campaign list, send-status all statuses, campaign detail 404, lead detail 404, campaign reconcile 403/404, stop-outreach 403/404); new signed-session (real cookie) regression tests for history, preview assets, status routes and CSRF-gated mutations; fixed lint errors in the receipt tests; removed an unused import.
- Prompt 6: README rewritten for project-specific setup; operator-staging.md gained the offline rehearsal evidence, a reproducible staging launch configuration, staging options/costs comparison, rollback procedure and approval request.
- Prompt 7: scope record for the staging validation (hosted checks blocked pending approval).
- Prompt 8 pilot extensions (`scripts/pilot-smoke.mjs`): Print Fast now also advances an opportunity stage and records a synthetic payment + refund; Website Rebuild now seeds a held deployment, runs the read-only provider status (mocked Vercel ready receipt), rejects a forged reconcile observation (409), and adopts the verified result through the signed receipt (record settles to `ready` with the published URL). The pilot still records zero sends and no real provider calls.
- Prompt 9: corrected the `scripts/pilot-smoke.mjs` summary message, which still said "zero sends or deployments"; the pilot records zero sends and exactly one adopted deployment.
- Prompt 9 inspection (this sprint): security-sensitive diff review found no new code defects. CSRF is enforced by the proxy for non-GET `/api/*` (same-origin `Origin` required) with per-route `isSameOriginRequest` mirrors for login, product-sales, stop-outreach, campaign reconcile, deployment reconcile and send-test; cache headers remain `private, no-store` via the proxy on matched paths and handler-level `no-store` on dot-path preview and explicit data routes; no route returns environment secrets (admin credentials are compared via SHA-256 digests with timing-safe equality); tenant/access controls keep per-route auth plus id/lead ownership checks; receipt signatures remain HMAC over the exact receipt bytes with constant-time comparison, 60 s TTL, and record-version (updatedAt) CAS; recovery scripts are unchanged in this sprint. Dependencies are unchanged (no `package.json` changes in this sprint).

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
| `node scripts/pilot-smoke.mjs` | passed; new assertions for stage, transaction, mocked Vercel status, forged rejection and adopted deployment; zero sends and exactly one adopted deployment |

Offline evidence: signed-out denials, `private, no-store` cache-control, sign-in, controlled restart, recovery-bundle backup/verify/restore, and the loopback production server were all exercised locally. CI: the `Regression checks` workflow was dispatched for ref `ff8906c` on branch `sprint/prompt-8-release-readiness`; that run completed with conclusion `success`. The same workflow was dispatched for ref `1364e15` on branch `sprint/prompt-9-hosted-validation`; that run also completed with conclusion `success` (pushes to sprint branches do not trigger the workflow because it only listens for `pull_request` and `workflow_dispatch`).

## Security audit (targeted checks; subagent audit could not run because the model provider quota was exhausted, so this section lists the checks performed)

Proxy `src/proxy.ts` stamps `private, no-store` on matched responses; mutating API routes require auth (cookie session) and the proxy requires same-origin `Origin` for non-GET `/api/*`; no route returns env secrets; preview routes enforce workspace path safety and `private, no-store`; the signed observation receipt flow is covered by tests including forgery/expiry/foreign-deployment rejection.

## Go/no-go matrix

| Gate | Status |
| --- | --- |
| Offline code-level gates (typecheck, lint, tests, build, preflight --offline, pilot-smoke) | GO (all pass) |
| Signed-receipt forgery/expiry/foreign rejection | GO (tests present; pilot asserts forged reconcile → 409) |
| Auth + no-store regression (history, preview assets, status routes) | GO (tests present) |
| Restart persistence and recovery bundle | GO (pilot + recovery bundle verified) |
| Isolated staging instance (Node 24, one replica, private SQLite + workspaces, strong synthetic admin credentials, HTTPS at approved edge, ACF_PILOT_OFFLINE=1) | BLOCKED (no host approved; setup prepared in `docs/operator-staging.md`) |
| Hosted edge check at an approved HTTPS origin | BLOCKED (no approved origin) |
| Authenticated browser journeys (sign-in, lead discovery, qualification, offer, drafts, sales stages, payment/refund ledger, website preview, held deployment recovery, anonymous denial, no-store headers, restart persistence, recovery backup/verify/restore) | BLOCKED (requires approved host) |
| One bounded Places query (live) | BLOCKED (needs separate approval) |
| One bounded AI provider request (live) | BLOCKED (needs separate approval) |
| Owner-controlled Gmail/Resend delivery/reply/opt-out cycle | BLOCKED (needs separate approval) |
| One disposable website hosting test | BLOCKED (needs separate approval) |
| Automated delivery | Disabled (by design; no Resend key in any rehearsal) |

## Staging instance preparation (Prompt 9)

No host is approved. The free-first target is one Oracle Cloud Always Free VM
(ARM) with a single Docker container replica using the existing
`Dockerfile`. The isolation requirements (Node 24, one web process, HTTPS
terminated at an approved access-control proxy, private SQLite outside the
checkout, dedicated workspaces directory, strong synthetic admin credentials
generated fresh, `ACF_PILOT_OFFLINE=1`) and the exact launch commands are
documented in `docs/operator-staging.md` — "Prompt 9 — isolated free-first
staging instance (prepared; hosted validation BLOCKED)". Nothing has been
provisioned and no hosted action has been executed.

## External scopes (A–E) still needed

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

## Costs

Offline work: $0 (local only). Live provider scopes: not measured; they
require explicit cost caps and separate approval.

## Smallest next action

Bhushan to (1) approve a named HTTPS staging origin (for example
`https://finder-staging.example.test`) and provision the free-first host
using the prepared setup in `docs/operator-staging.md`; (2) separately
approve the live scopes B–E with exact inputs and cost ceilings.
