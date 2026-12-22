"use client";

import { useState, type FormEvent } from "react";
import {
  formatSalesMoney, parseSalesAmount, salesStages, type SalesOpportunity, type SalesPipeline,
  type SalesTotals, type SalesTransaction,
} from "@/lib/sales-pipeline";

const field = "block mt-1 w-full min-h-11 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-base text-white";
const button = "min-h-11 rounded-md border border-zinc-600 px-4 py-2 text-sm font-medium disabled:opacity-50";

function Totals({ totals }: { totals: SalesTotals[] }) {
  if (!totals.length) return <p className="text-sm text-zinc-400">No transactions recorded.</p>;
  return totals.map(total => <dl key={total.currency}
    className="grid gap-2 rounded-md bg-zinc-900 p-3 text-sm tabular-nums sm:grid-cols-3">
    {([
      ["Gross", total.grossMinor], ["Refunds", total.refundsMinor], ["Net", total.netMinor],
    ] as const).map(([label, value]) => <div key={label} className="flex flex-wrap justify-between gap-1 sm:block">
      <dt className="text-zinc-400">{label}</dt>
      <dd className={label === "Net" ? "font-semibold text-emerald-300" : ""}>{formatSalesMoney(total.currency, value)}</dd>
    </div>)}
  </dl>);
}

export function PipelineOverview({ pipeline }: { pipeline: SalesPipeline }) {
  return <section id="sales-pipeline" aria-labelledby="pipeline-heading"
    className="scroll-mt-4 space-y-4 rounded-lg border border-zinc-800 p-4">
    <h2 id="pipeline-heading" className="text-xl font-semibold">Sales funnel</h2>
    <p className="text-sm text-zinc-300">{pipeline.opportunities.length} opportunities across all offers, including do-not-contact records.</p>
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {salesStages.map(stage => <div key={stage} className="rounded-md bg-zinc-900 p-3">
        <dt className="text-sm text-zinc-300">{stage}</dt>
        <dd className="text-xl font-semibold tabular-nums">{pipeline.counts[stage]}</dd>
      </div>)}
    </dl>
    <h3 className="font-medium">All recorded payments and refunds</h3>
    <Totals totals={pipeline.totals} />
  </section>;
}

function History({ transactions }: { transactions: SalesTransaction[] }) {
  if (!transactions.length) return null;
  return <section className="space-y-2">
    <h4 className="font-medium">Transaction history</h4>
    <ol className="divide-y divide-zinc-800 text-sm">
      {transactions.map(entry => <li key={entry.reference} className="space-y-1 py-2">
        <p className="flex flex-wrap justify-between gap-1 font-medium">
          <span>{entry.kind === "payment" ? "Payment" : "Refund"}</span>
          <span className="tabular-nums">{formatSalesMoney(entry.currency, entry.amountMinor)}</span>
        </p>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">Ref: {entry.reference}</p>
        <time className="text-zinc-400" dateTime={entry.recordedAt}>{new Date(entry.recordedAt).toLocaleString()}</time>
      </li>)}
    </ol>
  </section>;
}

type Update = { action: "set_stage"; stage: string } | {
  action: "record_transaction"; kind: string; reference: string; amountMinor: number; currency: string;
};

export type UpdateOpportunity = (input: Update & { draftId: string }) =>
  Promise<{ transactions?: SalesTransaction[]; reused?: boolean }>;

export function OpportunityControls({ opportunity, busy, update }: {
  opportunity: SalesOpportunity; busy: boolean; update: UpdateOpportunity;
}) {
  const { draftId, stage, totals } = opportunity;
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<SalesTransaction[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [kind, setKind] = useState("payment");
  const amountMinor = parseSalesAmount(amount, currency);

  async function toggle() {
    setOpen(!open);
    setError("");
    setNotice("");
    if (open) return;
    setLoading(true);
    try {
      const response = await fetch(`/api/product-sales?history=${encodeURIComponent(draftId)}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      setHistory((await response.json()).transactions);
    } catch {
      setError("Could not load transaction history. Close and reopen to retry.");
    } finally {
      setLoading(false);
    }
  }

  async function saveStage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = String(new FormData(event.currentTarget).get("stage"));
    setError("");
    setNotice("");
    try {
      await update({ action: "set_stage", draftId, stage: next });
      setNotice(`Stage saved: ${next}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save stage.");
    }
  }

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (amountMinor === null) return;
    setError("");
    setNotice("");
    try {
      const result = await update({
        action: "record_transaction", draftId, kind, amountMinor, currency, reference,
      });
      setHistory(result.transactions ?? []);
      setReference("");
      setAmount("");
      setNotice(result.reused ? "Already recorded. No duplicate added." : "Transaction recorded. No money moved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not confirm. Retry with the same reference.");
    }
  }

  return <div className="space-y-3 border-t border-zinc-800 pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm">Stage: <strong>{stage}</strong></p>
      <button type="button" className={button} disabled={busy || loading} aria-expanded={open}
        aria-controls={open ? `opportunity-${draftId}` : undefined} onClick={toggle}>
        {open ? "Close opportunity" : "Stage & payments"}
      </button>
    </div>
    {open && <div id={`opportunity-${draftId}`} className="space-y-4">
      <form onSubmit={saveStage} className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 grow">Current stage
          <select name="stage" key={stage} defaultValue={stage} className={field} disabled={busy}>
            {salesStages.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
        <button type="submit" className={button} disabled={busy}>Save stage</button>
      </form>
      <h4 className="font-medium">This opportunity</h4>
      <Totals totals={totals} />
      <form onSubmit={record}>
        <fieldset disabled={busy || loading} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-medium">Record a payment or refund</legend>
          <p className="text-sm text-zinc-400 sm:col-span-2">Record money already received or refunded. This does not move money.</p>
          <label>Transaction type
            <select className={field} value={kind} onChange={e => setKind(e.target.value)}>
              <option value="payment">Payment</option>
              <option value="refund">Refund</option>
            </select>
          </label>
          <label>Currency
            <input className={field} value={currency} onChange={e => setCurrency(e.target.value.toUpperCase())}
              autoCapitalize="characters" maxLength={3} pattern="[A-Za-z]{3}" required />
          </label>
          <div>
            <label htmlFor={`receipt-${draftId}`}>Amount</label>
            <input id={`receipt-${draftId}`} className={field} inputMode="decimal" required maxLength={18}
              value={amount} onChange={e => setAmount(e.target.value)} aria-describedby={`amount-${draftId}`} />
            <span id={`amount-${draftId}`} className="text-sm text-zinc-300" aria-live="polite">
              {amountMinor !== null ? formatSalesMoney(currency, amountMinor) :
                amount ? "Check the currency and enter a positive amount with the correct decimal places." : "Enter the amount as shown on the receipt."}
            </span>
          </div>
          <div>
            <label htmlFor={`ref-${draftId}`}>Transaction reference</label>
            <input id={`ref-${draftId}`} className={field} name="reference" required maxLength={120} autoComplete="off"
              value={reference} onChange={e => setReference(e.target.value)}
              autoCapitalize="none" spellCheck={false} aria-describedby={`reference-${draftId}`} />
            <span id={`reference-${draftId}`} className="text-sm text-zinc-300">Unique across all offers. Use the same reference if retrying.</span>
          </div>
          <button type="submit" disabled={amountMinor === null} className={button + " bg-zinc-100 text-zinc-950"}>
            {kind === "payment" ? "Record payment" : "Record refund"}
          </button>
        </fieldset>
      </form>
      <p role="status" className="text-sm text-emerald-300">{loading ? "Loading history…" : notice}</p>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <History transactions={history} />
    </div>}
  </div>;
}
