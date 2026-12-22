import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/lib/outreach-safety/gmail-oauth", () => ({ runConfiguredGmailFollowUpCycle: run }));
import { POST } from "@/app/api/internal/followups/route";

const secret = "a".repeat(40);
const request = (token = secret) => new Request("http://localhost/api/internal/followups", {
  method: "POST", headers: { authorization: "Bearer " + token }
});
beforeEach(() => {
  vi.stubEnv("FOLLOWUP_RUNNER_ENABLED", "1");
  vi.stubEnv("FOLLOWUP_RUNNER_SECRET", secret);
  run.mockReset();
});
afterEach(() => vi.unstubAllEnvs());
describe("scheduled follow-up endpoint", () => {
  it("fails closed by default", async () => {
    vi.stubEnv("FOLLOWUP_RUNNER_ENABLED", "");
    expect((await POST(request())).status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });
  it("rejects weak configuration and invalid credentials", async () => {
    expect((await POST(request("wrong"))).status).toBe(401);
    vi.stubEnv("FOLLOWUP_RUNNER_SECRET", "short");
    expect((await POST(request())).status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });
  it("returns only draft count and releases the lock on provider failure", async () => {
    run.mockRejectedValueOnce(new Error("sensitive provider error")).mockResolvedValueOnce(["draft-id"]);
    const failure = await POST(request());
    expect(failure.status).toBe(502);
    expect(await failure.text()).not.toContain("sensitive");
    expect(await (await POST(request())).json()).toEqual({ prepared: 1 });
  });
  it("rejects overlapping invocations in the same process", async () => {
    let finish!: (value: string[]) => void;
    run.mockImplementationOnce(() => new Promise<string[]>(resolve => { finish = resolve; }));
    const first = POST(request());
    expect((await POST(request())).status).toBe(409);
    finish([]);
    expect((await first).status).toBe(200);
  });
});
