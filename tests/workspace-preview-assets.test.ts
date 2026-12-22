import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/data/websites", () => ({ getWebsiteVersion: () => ({ workspaceId: "synthetic-site" }) }));
import { readWorkspacePreview } from "@/lib/website-preview";

let root: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

it("renders workspace HTML with local CSS and JS inlined for an isolated browser", async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "acf-preview-test-"));
  vi.stubEnv("WORKSPACES_ROOT", root);
  const folder = path.join(root, "synthetic-site");
  await mkdir(folder);
  await writeFile(path.join(folder, "index.html"), '<link rel="stylesheet" href="styles.css"><script defer src="site.js"></script><body><p>Example</p></body>');
  await writeFile(path.join(folder, "styles.css"), "p { color: red; }");
  await writeFile(path.join(folder, "site.js"), "console.info('sample');");
  const preview = await readWorkspacePreview("synthetic-version", []);
  expect(preview?.contentType).toContain("text/html");
  expect(preview?.content).toContain("<style>p { color: red; }</style>");
  expect(preview?.content).toContain("<p>Example</p><script>console.info('sample');</script></body>");
  expect(preview?.content).not.toContain('src="site.js"');
  // The public deployment artifact is never rewritten on disk.
  expect((await readWorkspacePreview("synthetic-version", ["styles.css"]))?.content).toBe("p { color: red; }");
});
