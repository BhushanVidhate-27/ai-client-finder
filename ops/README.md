# AI Client Finder private staging handoff

Operations-only branch from `9e7840b648da087df6769b5ba385dafd72e2d4fb` (review/acf-nightly-readiness). The exact app code passed GitHub CI run 52143055256: tests, build, production-pilot synthetic fixture, private Docker fixture. No actual provider or hosted integration has been verified. No patch upload needed now; this branch includes the guarded staging startup helper.

## Tomorrow

Create a separate private Codespace on this operations branch only with available no-charge included compute; no paid plan or billing upgrade. Keep port 3000 Private. Do not use Mapple's Codespace. From the clean Codespace repository terminal:

```bash
ACF_EXPECTED_COMMIT="$(git rev-parse HEAD)" bash ops/ACF-private-staging.sh --codespace
```

The helper generates local operator credentials outside the checkout, runs in offline/synthetic mode and builds the app. The helper includes health/auth checks, so wait until tomorrow. Configure real Places/AI/mail/deployment secrets outside Git only after scope and remaining free quota are verified. Actual provider probes are separate and bounded; no real lead outreach, no live postings, no production deploy. Stop the Codespace after the rehearsal.
