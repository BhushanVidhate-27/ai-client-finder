import { describe, expect, it } from "vitest";
import { providerCheckMessages, providerCheckText } from "@/app/deployment-provider-check";

describe("read-only deployment check display", () => {
  it("distinguishes provider ready from the unchanged local record without showing any provider URL", () => {
    expect(providerCheckText("d1", {
      deploymentId: "d1", providerCheck: "matched", providerStatus: "ready",
      url: "https://provider-fixture.invalid",
    })).toBe("Hosting provider reports: Ready. Local record unchanged.");
  });

  it.each(Object.entries(providerCheckMessages))("uses fixed safe copy for %s", (providerCheck, text) => {
    expect(providerCheckText("d1", {
      deploymentId: "d1", providerCheck, providerStatus: "ready", providerMessage: "unexpected raw text",
    })).toBe(text);
  });

  it.each([
    null,
    { deploymentId: "d2", providerCheck: "matched", providerStatus: "ready" },
    { deploymentId: "d1", providerCheck: "matched", providerStatus: "untrusted" },
    { deploymentId: "d1", providerCheck: "constructor" },
  ])("discards mismatched or unexpected input (%j)", (input) => {
    expect(providerCheckText("d1", input)).toBe(providerCheckMessages.unavailable);
  });
});
