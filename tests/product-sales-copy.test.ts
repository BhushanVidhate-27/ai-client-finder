import { describe, expect, it } from "vitest";
import { canIncludePrintFastOverview, formatProductSalesCopy, PRINT_FAST_PILOT_OVERVIEW } from "@/lib/product-sales-copy";

const direct = { mode: "print_shop" as const, subject: "Print Fast pilot: QR print orders", body: "Synthetic draft", suppressed: false };

describe("Print Fast reviewed copy", () => {
  it("only includes the public marketing page on explicit opt-in", () => {
    expect(formatProductSalesCopy(direct)).not.toContain(PRINT_FAST_PILOT_OVERVIEW);
    expect(canIncludePrintFastOverview(direct)).toBe(true);
    expect(formatProductSalesCopy(direct, true)).toBe(
      direct.subject + "\n\n" + direct.body + "\n\nPrint Fast pilot overview: " + PRINT_FAST_PILOT_OVERVIEW
    );
  });
  it("does not include it for another offer, a dealer or a historical generic draft", () => {
    for (const draft of [
      { ...direct, offerName: "Website Rebuild" },
      { ...direct, mode: "printer_dealer" as const },
      { ...direct, subject: "QR-based print orders for your shop" },
    ]) {
      expect(canIncludePrintFastOverview(draft)).toBe(false);
      expect(formatProductSalesCopy(draft, true)).not.toContain(PRINT_FAST_PILOT_OVERVIEW);
    }
  });
  it("does not expose suppressed or empty draft contents to the clipboard", () => {
    expect(formatProductSalesCopy({ ...direct, suppressed: true }, true)).toBeNull();
    expect(formatProductSalesCopy({ ...direct, body: "" }, true)).toBeNull();
  });
});
