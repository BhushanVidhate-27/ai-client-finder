# AI Client Finder

Single-operator Next.js (App Router) service for campaign discovery, follow-up
scheduling, deployment reconciliation and website publishing. Nothing is
deployed automatically; all hosted actions require owner approval.

## Requirements

- Node 24 or newer (Node 22 fails the offline preflight)
- npm with `--legacy-peer-deps` (the lockfile resolves cleanly with it; the
  default strict peer resolution reports a conflict between `vitest@5` and
  the root `@types/node` range)

## Setup

```sh
npm ci --legacy-peer-deps
npm run build
npm start
```

Development and tests: `npm run dev`, `npm test`, `npm run lint`.
Type-check after a build: `npx next typegen && npx tsc --noEmit`
(`next typegen` creates the generated route types that `tsc` needs).

Environment for real runs is listed in `.env.example`; the offline preflight
(`node scripts/operator-preflight.mjs --offline`) requires **no** runtime
`.env` files and no live provider settings.

## Scripts

- `scripts/operator-preflight.mjs [--offline]` — offline environment checks
- `scripts/operator-edge-check.mjs` — hosted staging edge check (needs
  `ACF_STAGING_ORIGIN` set to an explicit HTTPS staging hostname)
- `scripts/recovery-bundle.mjs` — paired SQLite + workspace bundle backup/
  verify/restore
- `scripts/sqlite-snapshot.mjs` — SQLite-only backup/verify/restore
- `scripts/pilot-smoke.mjs` — synthetic production pilot rehearsal

## Docs

- [Operator staging and restart checklist](docs/operator-staging.md) — offline
  runtime setup, recovery runbook, staging options and approval request
- [Product Sales pilot](docs/product-sales-pilot.md)
- [Manual real email send](docs/manual-real-email-send.md)

No secrets are stored in this repository; configuration secrets live in the
operator's secret manager or environment.
