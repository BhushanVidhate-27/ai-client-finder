"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import type { SalesDraft, SalesMode } from "@/lib/data/product-sales";

type Candidate = { placeId: string; name: string; address: string };
const inputStyle = "w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-white";
const actionStyle = "rounded-md border border-zinc-600 px-4 py-2 text-sm font-medium disabled:opacity-50";

export default function ProductSalesClient({ initialDrafts }: { initialDrafts: SalesDraft[] }) {
  const [mode, setMode] = useState<SalesMode>("print_shop");
  const [location, setLocation] = useState("");
  const [count, setCount] = useState(20);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [name, setName] = useState("");
  const [evidence, setEvidence] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [drafts, setDrafts] = useState(initialDrafts);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function post(input: object) {
    const response = await fetch("/api/product-sales", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  async function search(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage(""); setCandidates([]); setSelected(null); setConfirmed(false);
    try {
      const data = await post({ action: "search", mode, location, count });
      setCandidates(data.candidates);
      setMessage(data.candidates.length + " candidates. Independently verify relevance before saving a draft.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Search failed."); }
    finally { setBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault(); if (!selected || !confirmed) return;
    setBusy(true); setMessage("");
    try {
      const { draft } = await post({ action: "save", mode, placeId: selected.placeId, verifiedName: name, evidence, confirmed });
      setDrafts(current => [draft, ...current.filter(item => item.id !== draft.id)]);
      setSelected(null); setConfirmed(false); setMessage("Draft saved. Nothing was sent.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Save failed."); }
    finally { setBusy(false); }
  }

  async function suppress(id: string) {
    setBusy(true); setMessage("");
    try {
      const data = await post({ action: "suppress", id });
      setDrafts(data.drafts); setCandidates([]); setSelected(null); setMessage("Do-not-contact recorded across campaigns.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Update failed."); }
    finally { setBusy(false); }
  }

  return <main className="min-h-screen bg-zinc-950 text-zinc-100 px-4 py-8">
    <div className="mx-auto max-w-5xl space-y-8">
      <Link href="/" className="text-sm text-zinc-300 underline">Back to website sales</Link>
      <header><p className="text-sm text-red-400">Print Automation</p><h1 className="text-3xl font-semibold mt-2">Product sales</h1><p className="text-zinc-300 mt-2">Find potential shops and distribution partners. Research candidates and prepare individual drafts without automatic messaging.</p></header>
      <form onSubmit={search} className="grid gap-4 rounded-lg border border-zinc-800 p-4 sm:grid-cols-2">
        <label>Sales mode<select className={inputStyle} value={mode} disabled={busy} onChange={e => {setMode(e.target.value as SalesMode); setCandidates([]); setSelected(null); setConfirmed(false);}}>
          <option value="print_shop">Printing shops</option><option value="printer_dealer">Printer dealer partnerships</option>
        </select></label>
        <label>Location<input className={inputStyle} value={location} onChange={e => setLocation(e.target.value)} required maxLength={160} disabled={busy} placeholder="Pune, India" /></label>
        <label>Candidate limit<input className={inputStyle} type="number" min={1} max={60} value={count} onChange={e => setCount(Number(e.target.value))} required disabled={busy} /></label>
        <button className={actionStyle} disabled={busy || !location.trim()} type="submit">{busy ? "Working…" : "Find candidates"}</button>
        <p className="text-sm text-zinc-400 sm:col-span-2">Search is bounded by the configured Places API request budget. Candidate results are not verified prospects.</p>
      </form>
      <p role="status" aria-live="polite" className="text-sm text-zinc-200">{message}</p>
      {candidates.length > 0 && <section className="space-y-3"><h2 className="text-xl font-semibold">Candidates</h2>{candidates.map(candidate => <div key={candidate.placeId} className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
        <div><p className="font-medium">{candidate.name}</p><p className="text-sm text-zinc-400">{candidate.address}</p></div>
        <button type="button" disabled={busy} className={actionStyle} onClick={() => {setSelected(candidate); setName(""); setEvidence(""); setConfirmed(false);}}>Review</button>
      </div>)}</section>}
      {selected && <form onSubmit={save} className="space-y-3 rounded-lg border border-zinc-700 p-4">
        <h2 className="text-xl font-semibold">Verify {selected.name}</h2>
        <label className="block">Independently confirmed business name<input className={inputStyle} value={name} onChange={e => setName(e.target.value)} maxLength={160} required /></label>
        <label className="block">Independent source or verification note<input className={inputStyle} value={evidence} onChange={e => setEvidence(e.target.value)} maxLength={1000} required placeholder="Business website, directory with permission, or direct conversation" /></label>
        <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />I independently verified this business and its relevance. I will check applicable contact rules and permission before sending anything.</label>
        <button type="submit" disabled={busy || !confirmed} className={actionStyle}>Save draft for review</button>
      </form>}
      <section className="space-y-4"><h2 className="text-xl font-semibold">Saved drafts</h2>
        {drafts.length === 0 && <p className="text-zinc-400">No drafts saved yet.</p>}
        {drafts.map(draft => <article key={draft.id} className="rounded-lg border border-zinc-800 p-4 space-y-3">
          <div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">{draft.verifiedName}</h3><span className="text-sm text-zinc-400">{draft.mode === "print_shop" ? "Shop" : "Dealer"}</span></div>
          <p className="text-sm text-zinc-400 break-words">Evidence: {draft.evidence}</p>
          {draft.suppressed ? <p className="text-red-400">Do not contact — draft hidden</p> : <>
            <p className="font-medium">{draft.subject}</p><p className="whitespace-pre-wrap break-words text-zinc-300">{draft.body}</p>
            <button type="button" className={actionStyle} disabled={busy} onClick={async () => {try {await navigator.clipboard.writeText(draft.subject + "\n\n" + draft.body); setMessage("Draft copied for manual review.");} catch {setMessage("Clipboard unavailable. Select the text manually.");}}}>Copy draft</button>
            <button type="button" className={actionStyle + " ml-2 text-red-300"} disabled={busy} onClick={() => suppress(draft.id)}>Do not contact</button>
          </>}
        </article>)}
      </section>
    </div>
  </main>;
}
