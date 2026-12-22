import type { SalesDraft } from "@/lib/data/product-sales";

// Marketing page only. Never automatically include a signed artifact, payment,
// private dashboard, or Windows installer link in outgoing copy.
export const PRINT_FAST_PILOT_OVERVIEW = "https://bhushanvidhate-27.github.io/print-fast-india/";

type DraftCopy = Pick<SalesDraft, "mode" | "subject" | "body" | "suppressed" | "offerName">;

export function canIncludePrintFastOverview(draft: DraftCopy): boolean {
  return !draft.suppressed && draft.mode === "print_shop" && !draft.offerName &&
    draft.body.length > 0 && draft.subject.startsWith("Print Fast pilot:");
}

export function formatProductSalesCopy(draft: DraftCopy, includeOverview = false): string | null {
  if (draft.suppressed || !draft.subject || !draft.body) return null;
  const message = draft.subject + "\n\n" + draft.body;
  return includeOverview && canIncludePrintFastOverview(draft)
    ? message + "\n\nPrint Fast pilot overview: " + PRINT_FAST_PILOT_OVERVIEW
    : message;
}
