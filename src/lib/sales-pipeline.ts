export const salesStages = ["Reviewed", "Conversation", "Demo", "Proposal", "Won", "Lost"] as const;
export type SalesStage = typeof salesStages[number];

export interface SalesTransaction {
  reference: string;
  kind: "payment" | "refund";
  amountMinor: number;
  currency: string;
  recordedAt: string;
}

// A sum of individually safe integers can exceed Number.MAX_SAFE_INTEGER.
// Keep totals as integer strings across the JSON / React boundary.
export interface SalesTotals {
  currency: string;
  grossMinor: string;
  refundsMinor: string;
  netMinor: string;
}

export interface SalesOpportunity {
  draftId: string;
  verifiedName: string;
  offerId: string;
  offerName: string;
  offerRevision: number | null;
  suppressed: boolean;
  stage: SalesStage;
  totals: SalesTotals[];
}

export interface SalesPipeline {
  opportunities: SalesOpportunity[];
  counts: Record<SalesStage, number>;
  totals: SalesTotals[];
}

function currencyDigits(currency: string) {
  return new Intl.NumberFormat("en", { style: "currency", currency })
    .resolvedOptions().maximumFractionDigits ?? 2;
}

// Convert the operator's decimal text once, without floating-point arithmetic.
export function parseSalesAmount(amount: string, currency: string): number | null {
  if (!/^[A-Z]{3}$/.test(currency) || !/^\d+(?:\.\d+)?$/.test(amount)) return null;
  const digits = currencyDigits(currency);
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.length > digits) return null;
  const minor = Number(whole + fraction.padEnd(digits, "0"));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export function formatSalesMoney(currency: string, minor: string | number) {
  const digits = currencyDigits(currency);
  const value = String(minor).padStart(digits + 1, "0");
  return `${currency} ${digits ? `${value.slice(0, -digits)}.${value.slice(-digits)}` : value}`;
}
