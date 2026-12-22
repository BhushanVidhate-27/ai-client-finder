import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/data/db";
import { migrate, resetDatabase } from "@/lib/data/schema";
import { listSalesDrafts, saveSalesDraft, suppressSalesDraft } from "@/lib/data/product-sales";
import { saveOfferDraft, saveSalesOffer } from "@/lib/data/sales-offers";
import {
  listSalesTransactions, readSalesPipeline, recordSalesTransaction, SalesConflictError, setSalesStage,
} from "@/lib/data/sales-pipeline";
import { formatSalesMoney, parseSalesAmount, salesStages } from "@/lib/sales-pipeline";
import { formatProductSalesCopy } from "@/lib/product-sales-copy";
import { GET, POST } from "@/app/api/product-sales/route";

vi.mock("@/lib/auth/http", () => ({
  requireAuth: () => true, isSameOriginRequest: () => true, unauthorizedResponse: () => new Response(null, { status: 401 }),
}));

const shop = {
  placeId: "synthetic-pipeline", mode: "print_shop", verifiedName: "Fixture Print",
  evidence: "Synthetic independent review", confirmed: true,
};
const dealer = { ...shop, mode: "printer_dealer" };
const offer = { name: "Fixture offer", niche: "Printing", intent: "direct", note: "Operator wording" };
const payment = { reference: "receipt-1", amountMinor: 1250, kind: "payment" };
const endpoint = "http://localhost/api/product-sales";
const post = (body: object) => POST(new Request(endpoint, { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => resetDatabase(getDb()));

describe("draft-based sales opportunities", () => {
  it("upgrades an inhabited v14 database without rewriting or backfilling either kind of draft", () => {
    const db = getDb();
    db.exec(`DROP TABLE sales_transactions; DROP TABLE sales_opportunity_state;
      DELETE FROM migrations WHERE version = 15;`);
    const preset = saveSalesDraft(shop);
    const custom = saveOfferDraft({ ...shop, offerId: saveSalesOffer(offer).id, offerRevision: 1 });
    const originals = listSalesDrafts();
    migrate(db);
    migrate(db);
    expect(db.prepare("SELECT MAX(version) AS v FROM migrations").get()?.v).toBe(15);
    expect(listSalesDrafts()).toEqual(originals);
    expect(readSalesPipeline().counts).toEqual({
      Reviewed: 2, Conversation: 0, Demo: 0, Proposal: 0, Won: 0, Lost: 0,
    });
    expect(db.prepare("SELECT * FROM sales_opportunity_state").all()).toEqual([]);
    setSalesStage({ draftId: preset.id, stage: "Proposal" });
    recordSalesTransaction({ draftId: custom.id, ...payment });
    expect(readSalesPipeline().counts).toMatchObject({ Reviewed: 1, Proposal: 1 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("reopens each original opportunity and revision without sharing stages or money between offers", () => {
    const a = saveSalesDraft(shop);
    const b = saveSalesDraft(dealer);
    const original = saveSalesOffer(offer);
    const c = saveOfferDraft({ ...shop, offerId: original.id, offerRevision: 1 });
    const d = saveOfferDraft({ ...shop, offerId: saveSalesOffer({ ...offer, intent: "partner" }).id, offerRevision: 1 });
    setSalesStage({ draftId: a.id, stage: "Demo" });
    setSalesStage({ draftId: b.id, stage: "Lost" });
    setSalesStage({ draftId: c.id, stage: "Won" });
    recordSalesTransaction({ draftId: c.id, ...payment });
    const edited = saveSalesOffer({ ...offer, name: "Changed", offerId: original.id, offerRevision: 1 });
    expect(saveOfferDraft({ ...shop, offerId: edited.id, offerRevision: 2 })).toEqual({ id: c.id, reused: true });
    expect(saveSalesDraft(shop).id).toBe(a.id);
    expect(saveSalesDraft(dealer).id).toBe(b.id);
    const { counts, opportunities } = readSalesPipeline();
    expect(counts).toEqual({ Reviewed: 1, Conversation: 0, Demo: 1, Proposal: 0, Won: 1, Lost: 1 });
    expect(opportunities.find(o => o.draftId === c.id)).toMatchObject({
      offerId: original.id, offerName: offer.name, offerRevision: 1, stage: "Won", totals: [{ netMinor: "1250" }],
    });
    for (const draft of [a, b, d]) expect(opportunities.find(o => o.draftId === draft.id)?.totals).toEqual([]);
  });

  it("keeps do-not-contact global while preserving history and allowing a refund", () => {
    const a = saveSalesDraft(shop);
    saveSalesDraft(dealer);
    const custom = saveOfferDraft({ ...shop, offerId: saveSalesOffer(offer).id, offerRevision: 1 });
    recordSalesTransaction({ draftId: custom.id, ...payment });
    suppressSalesDraft(a.id);
    recordSalesTransaction({ draftId: custom.id, reference: "return-1", kind: "refund", amountMinor: 250 });
    setSalesStage({ draftId: custom.id, stage: "Lost" });
    expect(readSalesPipeline().opportunities.every(o => o.suppressed)).toBe(true);
    expect(listSalesDrafts().every(d => !d.subject && !d.body && formatProductSalesCopy(d, true) === null)).toBe(true);
    expect(() => saveSalesDraft(dealer)).toThrow("opted out");
    expect(listSalesTransactions(custom.id)).toMatchObject([
      { reference: "return-1", kind: "refund", amountMinor: 250, currency: "INR" },
      { reference: "receipt-1", kind: "payment", amountMinor: 1250, currency: "INR" },
    ]);
    expect(readSalesPipeline().totals).toEqual([
      { currency: "INR", grossMinor: "1250", refundsMinor: "250", netMinor: "1000" },
    ]);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM outreach_sends").get()?.n).toBe(0);
  });

  it("counts current stages, including old opportunities outside the draft message limit", () => {
    const draftId = saveSalesDraft(shop).id;
    getDb().prepare("UPDATE product_sales_drafts SET created_at = '2000-01-01' WHERE id = ?").run(draftId);
    for (let i = 0; i < 200; i++) saveSalesDraft({ ...shop, placeId: `new-${i}` });
    expect(listSalesDrafts()).toHaveLength(200);
    expect(listSalesDrafts().some(d => d.id === draftId)).toBe(false);
    for (const stage of salesStages) {
      setSalesStage({ draftId, stage });
      expect(readSalesPipeline().counts[stage]).toBe(stage === "Reviewed" ? 201 : 1);
    }
    recordSalesTransaction({ ...payment, draftId });
    const pipeline = readSalesPipeline();
    expect(pipeline.counts).toEqual({ Reviewed: 200, Conversation: 0, Demo: 0, Proposal: 0, Won: 0, Lost: 1 });
    expect(pipeline.totals[0].grossMinor).toBe("1250");
    expect(pipeline.opportunities.find(o => o.draftId === draftId)?.totals).toEqual(pipeline.totals);
  });
});

describe("manual sales ledger", () => {
  it("deduplicates simultaneous submissions and refuses global reference conflicts", async () => {
    const draftId = saveSalesDraft(shop).id;
    const other = saveSalesDraft(dealer).id;
    const action = { action: "record_transaction", draftId, ...payment };
    const results = await Promise.all([post(action), post({ ...action, reference: " receipt-1 ", currency: "inr" })]);
    const replies = await Promise.all(results.map(response => response.json()));
    expect(replies.map(reply => reply.reused).sort()).toEqual([false, true]);
    expect(replies[0].transaction).toEqual(replies[1].transaction);
    for (const change of [{ kind: "refund" }, { amountMinor: 1200 }, { currency: "USD" }, { draftId: other }]) {
      expect((await post({ ...action, ...change })).status).toBe(409);
    }
    const refund = { ...action, kind: "refund", reference: "refund-a" };
    const competing = await Promise.all([post(refund), post({ ...refund, reference: "refund-b" })]);
    expect(competing.map(r => r.status).sort()).toEqual([200, 409]);
    const accepted = await competing.find(r => r.ok)!.json();
    expect(await (await post({ ...refund, reference: accepted.transaction.reference })).json()).toMatchObject({
      reused: true, transaction: accepted.transaction, pipeline: { totals: [{ netMinor: "0" }] },
    });
    const history = await GET(new Request(`${endpoint}?history=${draftId}`));
    expect(history.headers.get("cache-control")).toBe("private, no-store");
    expect((await history.json()).transactions).toEqual([accepted.transaction, replies[0].transaction]);
    expect(listSalesTransactions(other)).toEqual([]);
  });

  it("isolates balances by opportunity and currency, and keeps totals exact above MAX_SAFE_INTEGER", () => {
    const draftId = saveSalesDraft(shop).id;
    const other = saveSalesDraft(dealer).id;
    recordSalesTransaction({ ...payment, draftId });
    recordSalesTransaction({ ...payment, draftId: other, reference: "other", amountMinor: 5000 });
    recordSalesTransaction({ ...payment, draftId, reference: "usd", currency: "USD", amountMinor: Number.MAX_SAFE_INTEGER });
    recordSalesTransaction({ ...payment, draftId, reference: "usd2", currency: "USD", amountMinor: 2 });
    const refund = { draftId, kind: "refund", reference: "return", amountMinor: 1249 };
    expect(() => recordSalesTransaction({ ...refund, currency: "EUR" })).toThrow(SalesConflictError);
    recordSalesTransaction(refund);
    expect(() => recordSalesTransaction({ ...refund, reference: "excess", amountMinor: 2 })).toThrow(SalesConflictError);
    const pipeline = readSalesPipeline();
    const usd = { currency: "USD", grossMinor: "9007199254740993", refundsMinor: "0", netMinor: "9007199254740993" };
    expect(pipeline.totals).toEqual([
      { currency: "INR", grossMinor: "6250", refundsMinor: "1249", netMinor: "5001" }, usd,
    ]);
    expect(pipeline.opportunities.find(o => o.draftId === draftId)?.totals).toEqual([
      { currency: "INR", grossMinor: "1250", refundsMinor: "1249", netMinor: "1" }, usd,
    ]);
    expect(formatSalesMoney("USD", usd.netMinor)).toBe("USD 90071992547409.93");
  });

  it("checks draft, stage, transaction type, reference, currency and minor units before writing", async () => {
    const draftId = saveSalesDraft(shop).id;
    const stage = { action: "set_stage", draftId, stage: "Conversation" };
    expect((await post({ ...stage, stage: "Pending" })).status).toBe(400);
    expect((await post({ ...stage, draftId: "missing" })).status).toBe(400);
    expect(await (await post(stage)).json()).toMatchObject({ pipeline: { counts: { Conversation: 1 } } });
    for (const invalid of [
      { draftId: "missing" }, { kind: "charge" }, { reference: " " }, { reference: "a\nb" },
      { currency: "US" }, { currency: null }, { amountMinor: 0 }, { amountMinor: -5 },
      { amountMinor: "1250" }, { amountMinor: 1.5 }, { amountMinor: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      expect((await post({ action: "record_transaction", draftId, ...payment, ...invalid })).status).toBe(400);
    }
    expect(listSalesTransactions(draftId)).toEqual([]);
  });

  it("parses decimal receipt text without rounding or assuming two places in every currency", () => {
    expect(parseSalesAmount("1.15", "INR")).toBe(115);
    expect(parseSalesAmount("0.001", "KWD")).toBe(1);
    expect(parseSalesAmount("123", "JPY")).toBe(123);
    expect(parseSalesAmount("1.1", "JPY")).toBeNull();
    for (const amount of ["", "0.00", "1.001", "2e2", "-2", "90071992547409.92"]) {
      expect(parseSalesAmount(amount, "INR")).toBeNull();
    }
  });
});
