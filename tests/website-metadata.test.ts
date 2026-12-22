import { beforeEach, expect, it } from "vitest";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { createWebsiteProjectVersion, updateWebsiteVersionResult, getWebsiteVersion } from "@/lib/data/websites";

beforeEach(() => resetDatabase(getDb()));

it("persists metadata-only updates without changing version status", () => {
  const version = createWebsiteProjectVersion("metadata-lead");
  updateWebsiteVersionResult(version.projectId, { metadata: { first: true } });
  updateWebsiteVersionResult(version.projectId, { metadata: { second: true } });
  const stored = getWebsiteVersion(version.projectId);
  expect(stored?.metadata).toEqual({ first: true, second: true });
  expect(stored?.status).toBe("draft");
});
