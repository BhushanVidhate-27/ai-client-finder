import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { getLeadByPlaceId } from "@/lib/data/leads";
import { getOutreachOptOut } from "@/lib/data/outreach";
import { listSalesDrafts, saveSalesDraft, suppressSalesDraft } from "@/lib/data/product-sales";

const input = { mode: "print_shop", placeId: "example-place-id", verifiedName: "Example Printing", evidence: "Independently verified by operator", confirmed: true };
beforeEach(() => resetDatabase(getDb()));

describe("draft-only product acquisition", () => {
  it("requires manual verification and rejects unknown modes", () => {
    expect(() => saveSalesDraft({ ...input, confirmed: false })).toThrow();
    expect(() => saveSalesDraft({ ...input, mode: "invalid" })).toThrow();
    expect(() => saveSalesDraft({ ...input, evidence: "" })).toThrow();
    expect(listSalesDrafts()).toHaveLength(0);
  });
  it("stores one draft per canonical lead and mode without authorizing transport", () => {
    const a = saveSalesDraft(input);
    expect(saveSalesDraft(input).id).toBe(a.id);
    const b = saveSalesDraft({ ...input, mode: "printer_dealer" });
    expect(b.leadId).toBe(a.leadId);
    expect(listSalesDrafts()).toHaveLength(2);
    expect(a.body).toContain("walkthrough using a sample PDF");
    expect(a.body).toContain("confirms payment manually");
    expect(a.body).toContain("No installation is needed for the walkthrough");
    expect(a.body).not.toMatch(/https?:\/\/|\.exe\b|download/i);
    expect(b.body).toContain("referral partnership");
    expect(b.body).not.toContain("walkthrough");
    for (const draft of [a, b]) {
      expect(draft.subject).toContain("Print Fast pilot");
      expect(draft.body).toContain("Print Fast");
      expect(draft.body).not.toMatch(/Razorpay|lifetime|production.ready|₹/i);
    }
    expect(getLeadByPlaceId(input.placeId)?.qualification?.qualified).toBe(false);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM outreach_sends").get()?.n).toBe(0);
  });
  it("shares opt-outs across sales modes and hides prior drafts", () => {
    const a = saveSalesDraft(input);
    saveSalesDraft({ ...input, mode: "printer_dealer" });
    suppressSalesDraft(a.id);
    expect(getOutreachOptOut(a.leadId)).not.toBeNull();
    expect(listSalesDrafts().every(d => d.suppressed && !d.body && !d.subject)).toBe(true);
    expect(() => saveSalesDraft(input)).toThrow("opted out");
  });
});
