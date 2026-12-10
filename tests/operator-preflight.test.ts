import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { operatorPreflight } from "../scripts/operator-preflight.mjs";

it("reports missing persistence, auth and incomplete follow-up configuration", () => {
  const result = operatorPreflight({FOLLOWUP_RUNNER_ENABLED: "1"}, "24.0.0");
  expect(result.ok).toBe(false);
  expect(result.issues).toHaveLength(5);
  expect(result.placesConfigured).toBe(false);
});

it("passes explicit writable paths without including configuration values", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "operator-preflight-"));
  const example = "synthetic-value-that-must-not-be-echoed";
  try {
    const result = operatorPreflight({
      ADMIN_USERNAME: example, ADMIN_PASSWORD: example, SESSION_SECRET: example,
      DATABASE_PATH: path.join(root, "test.sqlite"), WORKSPACES_ROOT: root, GOOGLE_MAPS_API_KEY: example,
    }, "24.0.0");
    expect(result.ok).toBe(true);
    expect(result.placesConfigured).toBe(true);
    expect(JSON.stringify(result)).not.toContain(example);
    expect(JSON.stringify(result)).not.toContain(root);
  } finally { rmSync(root, {recursive:true, force:true}); }
});
