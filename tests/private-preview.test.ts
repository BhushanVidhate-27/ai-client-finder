import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ requireAuth: vi.fn(), readWorkspacePreview: vi.fn(), getWebsiteProject: vi.fn() }));
vi.mock("@/lib/auth/http", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/http")>(),
  requireAuth: mocked.requireAuth,
}));
vi.mock("@/lib/website-preview", () => ({ readWorkspacePreview: mocked.readWorkspacePreview }));
vi.mock("@/lib/website-store", () => ({ getWebsiteProject: mocked.getWebsiteProject }));

import { GET as rootPreview } from "@/app/preview/[projectId]/route";
import { GET as nestedPreview } from "@/app/preview/[projectId]/[...path]/route";

import { isSafeWorkspaceRelativePath } from "@/lib/website-coding/workspace";

const params = { projectId: "synthetic-preview" };
const root = () => rootPreview(new Request("http://localhost/preview/synthetic-preview"), { params: Promise.resolve(params) });
const sub = () => nestedPreview(new Request("http://localhost/preview/synthetic-preview/styles.css"), {
  params: Promise.resolve({...params, path: ["styles.css"]}),
});

beforeEach(() => vi.resetAllMocks());

describe("private generated previews", () => {
  it("accepts normal generated artifacts in a workspace", () => {
    expect(isSafeWorkspaceRelativePath("index.html")).toBe(true);
    expect(isSafeWorkspaceRelativePath("assets/styles.css")).toBe(true);
  });
  it("does not read files or project metadata without a session", async () => {
    mocked.requireAuth.mockResolvedValue(null);
    for (const response of [await root(), await sub()]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(mocked.readWorkspacePreview).not.toHaveBeenCalled();
    expect(mocked.getWebsiteProject).not.toHaveBeenCalled();
  });
  it("isolates session-protected generated HTML and serves preview styles", async () => {
    mocked.requireAuth.mockResolvedValue("operator");
    mocked.readWorkspacePreview
      .mockResolvedValueOnce({content: "<h1>Sample</h1>", contentType: "text/html; charset=utf-8"})
      .mockResolvedValueOnce({content: "h1 { color: blue }", contentType: "text/css; charset=utf-8"});
    const html = await root();
    expect(html.status).toBe(200);
    expect(html.headers.get("Cache-Control")).toBe("private, no-store");
    expect(html.headers.get("Content-Security-Policy")).toContain("sandbox allow-scripts");
    expect(html.headers.get("Content-Security-Policy")).not.toContain("allow-same-origin");
    expect(html.headers.get("Content-Security-Policy")).toContain("connect-src 'none'");
    expect(await html.text()).toContain("Sample");
    const css = await sub();
    expect(css.headers.get("Content-Type")).toContain("text/css");
    expect(css.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await css.text()).toContain("color: blue");
  });
  it("suppresses caching of missing previews too", async () => {
    mocked.requireAuth.mockResolvedValue("operator");
    const response = await root();
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });
});
