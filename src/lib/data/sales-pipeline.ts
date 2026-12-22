import { getDb, withTransaction } from "@/lib/data/db";
import { SalesInputError } from "@/lib/data/product-sales";
import {
  salesStages, type SalesPipeline, type SalesStage, type SalesTotals, type SalesTransaction,
} from "@/lib/sales-pipeline";

export class SalesConflictError extends Error {}

function draftId(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 100) {
    throw new SalesInputError("Choose a saved draft.");
  }
  return value;
}

// This must be the FIRST statement in the deferred transaction. Even on
// conflict, the INSERT acquires SQLite's writer lock before we read a
// reference or balance, so another process cannot spend the same balance.
function ensureOpportunity(id: string) {
  const db = getDb();
  db.prepare(`
    INSERT INTO sales_opportunity_state (draft_id, preset_id, custom_id)
    SELECT id, id, NULL FROM product_sales_drafts WHERE id = ?
    UNION ALL
    SELECT id, NULL, id FROM sales_offer_drafts WHERE id = ?
    ON CONFLICT(draft_id) DO NOTHING
  `).run(id, id);
  if (!db.prepare("SELECT 1 FROM sales_opportunity_state WHERE draft_id = ?").get(id)) {
    throw new SalesInputError("Opportunity not found.");
  }
}

export function setSalesStage(input: Record<string, unknown>) {
  const id = draftId(input.draftId);
  const stage = salesStages.find(value => value === input.stage);
  if (!stage) throw new SalesInputError("Choose a valid sales stage.");
  withTransaction(() => {
    ensureOpportunity(id);
    getDb().prepare("UPDATE sales_opportunity_state SET stage = ? WHERE draft_id = ?").run(stage, id);
  });
}

function transaction(row: Record<string, unknown>): SalesTransaction {
  return {
    reference: String(row.reference),
    kind: row.kind as SalesTransaction["kind"],
    currency: String(row.currency),
    amountMinor: Number(row.amount_minor),
    recordedAt: String(row.recorded_at),
  };
}

export function listSalesTransactions(value: unknown): SalesTransaction[] {
  const id = draftId(value);
  return getDb().prepare("SELECT * FROM sales_transactions WHERE draft_id = ? ORDER BY id DESC")
    .all(id).map(transaction);
}

export function recordSalesTransaction(input: Record<string, unknown>) {
  const id = draftId(input.draftId);
  const { reference, kind, amountMinor, currency = "INR" } = input;
  if (typeof reference !== "string" || !reference.trim() || reference.trim().length > 120 ||
      /[\u0000-\u001f\u007f]/.test(reference)) {
    throw new SalesInputError("Enter a unique transaction reference (up to 120 characters).");
  }
  if (kind !== "payment" && kind !== "refund") throw new SalesInputError("Choose payment or refund.");
  if (typeof amountMinor !== "number" || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new SalesInputError("Enter a positive whole number of minor units.");
  }
  if (typeof currency !== "string" || !/^[A-Za-z]{3}$/.test(currency.trim()) ||
      !Intl.supportedValuesOf("currency").includes(currency.trim().toUpperCase())) {
    throw new SalesInputError("Enter a valid three-letter currency code, such as INR.");
  }
  const code = currency.trim().toUpperCase();
  const ref = reference.trim();
  return withTransaction(() => {
    ensureOpportunity(id);
    const db = getDb();
    const prior = db.prepare("SELECT * FROM sales_transactions WHERE reference = ?").get(ref);
    if (prior) {
      if (prior.draft_id !== id || prior.kind !== kind || prior.currency !== code || prior.amount_minor !== amountMinor) {
        throw new SalesConflictError("This reference is already recorded with different details.");
      }
      return { transaction: transaction(prior), reused: true };
    }

    if (kind === "refund") {
      const rows = db.prepare(`SELECT kind, amount_minor FROM sales_transactions
        WHERE draft_id = ? AND currency = ?`).all(id, code);
      let balance = BigInt(0);
      for (const row of rows) {
        const amount = BigInt(Number(row.amount_minor));
        balance += row.kind === "payment" ? amount : -amount;
      }
      if (BigInt(amountMinor) > balance) {
        throw new SalesConflictError(`Refund exceeds the available ${code} balance for this opportunity.`);
      }
    }

    const recordedAt = new Date().toISOString();
    db.prepare(`INSERT INTO sales_transactions (draft_id, reference, kind, amount_minor, currency, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, ref, kind, amountMinor, code, recordedAt);
    return { transaction: { reference: ref, kind, amountMinor, currency: code, recordedAt }, reused: false };
  });
}

type Balances = Map<string, { gross: bigint; refunds: bigint }>;

function addAmount(balances: Balances, currency: string, kind: unknown, amount: bigint) {
  const balance = balances.get(currency) ?? { gross: BigInt(0), refunds: BigInt(0) };
  if (kind === "payment") balance.gross += amount;
  else balance.refunds += amount;
  balances.set(currency, balance);
}

function totals(balances: Balances): SalesTotals[] {
  return Array.from(balances, ([currency, { gross, refunds }]) => ({
    currency,
    grossMinor: String(gross),
    refundsMinor: String(refunds),
    netMinor: String(gross - refunds),
  })).sort((a, b) => a.currency.localeCompare(b.currency));
}

// Read both draft tables directly, not the bounded list of draft messages.
// Join against the saved revision, never the current offer definition.
export function readSalesPipeline(): SalesPipeline {
  return withTransaction(() => {
    const db = getDb();
    const rows = db.prepare(`
      WITH drafts AS (
        SELECT id, lead_id, verified_name, created_at, mode AS offer_id,
          CASE mode WHEN 'print_shop' THEN 'Shop' ELSE 'Dealer' END AS offer_name,
          NULL AS offer_revision
        FROM product_sales_drafts
        UNION ALL
        SELECT d.id, d.lead_id, d.verified_name, d.created_at, d.offer_id, r.name, d.offer_revision
        FROM sales_offer_drafts d JOIN sales_offer_revisions r
          ON r.offer_id = d.offer_id AND r.revision = d.offer_revision
      )
      SELECT d.*, COALESCE(s.stage, 'Reviewed') AS stage, o.lead_id IS NOT NULL AS suppressed
      FROM drafts d LEFT JOIN sales_opportunity_state s ON s.draft_id = d.id
      LEFT JOIN outreach_opt_outs o ON o.lead_id = d.lead_id
      ORDER BY d.created_at DESC, d.id
    `).all();

    // Avoid SQLite SUM's signed-64-bit limit and JS floating point rounding.
    const all: Balances = new Map();
    const perDraft = new Map<string, Balances>();
    for (const row of db.prepare("SELECT draft_id, kind, currency, amount_minor FROM sales_transactions").all()) {
      const id = String(row.draft_id);
      const balances = perDraft.get(id) ?? new Map();
      const amount = BigInt(Number(row.amount_minor));
      addAmount(balances, String(row.currency), row.kind, amount);
      addAmount(all, String(row.currency), row.kind, amount);
      perDraft.set(id, balances);
    }
    const counts = Object.fromEntries(salesStages.map(stage => [stage, 0])) as SalesPipeline["counts"];
    const opportunities = rows.map(row => {
      const stage = row.stage as SalesStage;
      counts[stage]++;
      return {
        draftId: String(row.id),
        verifiedName: String(row.verified_name),
        offerId: String(row.offer_id),
        offerName: String(row.offer_name),
        offerRevision: row.offer_revision === null ? null : Number(row.offer_revision),
        suppressed: Boolean(row.suppressed),
        stage,
        totals: totals(perDraft.get(String(row.id)) ?? new Map()),
      };
    });
    return { opportunities, counts, totals: totals(all) };
  });
}
