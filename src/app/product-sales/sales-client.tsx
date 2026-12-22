"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import type { SalesDraft, SalesMode } from "@/lib/data/product-sales";

import type { SalesOffer } from "@/lib/data/sales-offers";
import { canIncludePrintFastOverview, formatProductSalesCopy } from "@/lib/product-sales-copy";
import type { SalesPipeline } from "@/lib/sales-pipeline";
import { OpportunityControls, PipelineOverview, type UpdateOpportunity } from "./pipeline";

type Candidate = { placeId: string; name: string; address: string };
const inputStyle = "w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-white";
const actionStyle = "rounded-md border border-zinc-600 px-4 py-2 text-sm font-medium disabled:opacity-50";
const blankVerification = { verifiedName: "", streetAddress: "", city: "", source: "", observedOn: "", placeId: "", relevance: "unknown", confirmed: false };

export default function ProductSalesClient({ initialDrafts, initialOffers, initialPipeline }: {
  initialDrafts: SalesDraft[]; initialOffers: SalesOffer[]; initialPipeline: SalesPipeline;
}) {
  const [mode, setMode] = useState<SalesMode>("print_shop");
  const [offers, setOffers] = useState(initialOffers);
  const [selectedOfferId, setSelectedOfferId] = useState("");
  const [offerName, setOfferName] = useState("");
  const [niche, setNiche] = useState("");
  const [intent, setIntent] = useState<"direct" | "partner">("direct");
  const [note, setNote] = useState("");
  const currentOffer = offers.find(offer => offer.id === selectedOfferId);
  const profile = currentOffer ? { offerId: currentOffer.id, offerRevision: currentOffer.revision } : {};
  const [location, setLocation] = useState("");
  const [count, setCount] = useState(20);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<Candidate | "manual" | null>(null);
  const [verification, setVerification] = useState(blankVerification);
  const [opened, setOpened] = useState<string | null>(null);
  const verificationHeading = useRef<HTMLHeadingElement>(null);
  const savedHeading = useRef<HTMLHeadingElement>(null);
  const [drafts, setDrafts] = useState(initialDrafts);
  const [pipeline, setPipeline] = useState(initialPipeline);
  const [filter, setFilter] = useState("");
  const [offerFilter, setOfferFilter] = useState("");
  const [limit, setLimit] = useState(200);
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

  const updateOpportunity: UpdateOpportunity = async input => {
    setBusy(true);
    try {
      const data = await post(input);
      setPipeline(data.pipeline);
      return data;
    } finally {
      setBusy(false);
    }
  };

  async function search(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage(""); setCandidates([]); setSelected(null);
    try {
      const data = await post({ action: "search", mode, location, count, ...profile });
      setCandidates(data.candidates);
      const result = data.candidates.length ? `${data.candidates.length} unverified candidates.` : "No eligible candidates in the returned results.";
      setMessage(data.partial ? `Partial results. ${result} ${data.warning}` : `${result} ${data.candidates.length ? "Verify a candidate independently before drafting." : "Try another location or enter a business manually."}`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Search failed."); }
    finally { setBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault(); if (!selected || !verification.confirmed || verification.relevance !== "fit") return;
    setBusy(true); setMessage("");
    try {
      const { draft, reused, pipeline } = await post({
        action: "save_verified", includePipeline: true, mode, ...verification,
        placeId: selected === "manual" ? verification.placeId.trim() : selected.placeId, ...profile,
      });
      setDrafts(current => [draft, ...current.filter(item => item.id !== draft.id)]);
      setPipeline(pipeline);
      setFilter("");
      setOfferFilter("");
      setOpened(draft.id);
      setSelected(null);
      setMessage(reused ? "Earlier draft reopened unchanged. Nothing was sent." : "Draft saved. Nothing was sent.");
      savedHeading.current?.focus();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Save failed."); }
    finally { setBusy(false); }
  }

  function beginVerification(candidate: Candidate | "manual") {
    setVerification(blankVerification);
    setSelected(candidate);
    setMessage("");
    requestAnimationFrame(() => verificationHeading.current?.focus());
  }

  function field<K extends keyof typeof blankVerification>(key: K, value: (typeof blankVerification)[K]) {
    setVerification(current => ({ ...current, [key]: value }));
  }

  function selectOffer(value: string) {
    const offer = offers.find(item => item.id === value);
    setSelectedOfferId(value);
    setOfferName(offer?.name ?? "");
    setNiche(offer?.niche ?? "");
    setIntent(offer?.intent ?? "direct");
    setNote(offer?.note ?? "");
    setCandidates([]);
    setSelected(null);
  }

  async function saveOffer(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const { offer } = await post({ action: "save_offer", name: offerName, niche, intent, note, ...profile });
      setOffers(current => [offer, ...current.filter(item => item.id !== offer.id)]);
      setSelectedOfferId(offer.id);
      setCandidates([]);
      setSelected(null);
      setMessage("Offer saved. No campaign was started.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Offer could not be saved."); }
    finally { setBusy(false); }
  }

  async function copyDraft(draft: SalesDraft, includeOverview = false) {
    const text = formatProductSalesCopy(draft, includeOverview);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setMessage(includeOverview ? "Draft copied with the public pilot overview. Nothing was sent." : "Draft copied for manual review.");
    } catch { setMessage("Clipboard unavailable. Select the text manually."); }
  }

  async function suppress(id: string) {
    setBusy(true); setMessage("");
    try {
      const data = await post({ action: "suppress", id, includePipeline: true });
      setPipeline(data.pipeline);
      setDrafts(data.drafts); setCandidates([]); setSelected(null); setMessage("Do-not-contact recorded across campaigns.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Update failed."); }
    finally { setBusy(false); }
  }

  // Preserve the saved-draft order (including a just-reopened draft). Older
  // opportunities still have stage and ledger controls without loading copy.
  const draftIndex = new Map(drafts.map((draft, index) => [draft.id, index]));
  const query = filter.trim().toLowerCase();
  const matches = pipeline.opportunities.filter(item =>
    (!offerFilter || item.offerId === offerFilter) && item.verifiedName.toLowerCase().includes(query)
  ).sort((a, b) => (draftIndex.get(a.draftId) ?? drafts.length) - (draftIndex.get(b.draftId) ?? drafts.length));

  return <main className="min-h-screen bg-zinc-950 text-zinc-100 px-4 py-8">
    <div className="mx-auto max-w-5xl space-y-8">
      <Link href="/" className="text-sm text-zinc-300 underline">Go to Website Rebuild leads</Link>
      <header><p className="text-sm text-red-400">Draft-only workspace</p><h1 className="text-3xl font-semibold mt-2">Print Fast sales</h1><p className="text-zinc-300 mt-2">Find print shops for the pilot or printer dealers for potential partnerships. Verify each business and prepare a draft; nothing is sent automatically.</p></header>
      <a className="inline-block text-sm text-zinc-200 underline" href="#sales-pipeline">View sales funnel, payments and saved drafts</a>
      <section className="rounded-lg border border-zinc-800 p-4">
        <label>Offer <select className={inputStyle} value={selectedOfferId} disabled={busy} onChange={e => selectOffer(e.target.value)}>
          <option value="">Print Fast pilot presets</option>
          {offers.map(offer => <option key={offer.id} value={offer.id}>{offer.name} (v{offer.revision})</option>)}
        </select></label>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm underline">{currentOffer ? "Edit this offer" : "Create a reusable offer"}</summary>
          <form className="mt-3 space-y-3" onSubmit={saveOffer}>
            <label className="block">Offer name<input className={inputStyle} required maxLength={100} value={offerName} onChange={e => setOfferName(e.target.value)} /></label>
            <label className="block">Business type to search<input className={inputStyle} required maxLength={160} value={niche} onChange={e => setNiche(e.target.value)} /></label>
            <label className="block">Objective<select className={inputStyle} value={intent} onChange={e => setIntent(e.target.value === "partner" ? "partner" : "direct")}>
              <option value="direct">Direct sales</option><option value="partner">Partner referral</option>
            </select></label>
            <label className="block">Offer description for drafts<input className={inputStyle} required maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></label>
            <p className="text-sm text-zinc-400">Confirm pilot availability, pricing, and payment features before making any promise. Old drafts keep their original wording.</p>
            <button type="submit" className={actionStyle} disabled={busy}>{currentOffer ? "Save a new revision" : "Save reusable offer"}</button>
          </form>
        </details>
      </section>
      <section className="space-y-4 rounded-lg border border-zinc-800 p-4">
        <h2 className="text-xl font-semibold">Find or enter a business</h2>
        {!currentOffer && <label className="block">Sales mode<select className={inputStyle} value={mode} disabled={busy} onChange={e => {setMode(e.target.value as SalesMode); setCandidates([]); setSelected(null);}}>
          <option value="print_shop">Print Fast pilot for print shops</option><option value="printer_dealer">Print Fast dealer partnerships</option>
        </select></label>}
        <button type="button" className={actionStyle} disabled={busy} onClick={() => beginVerification("manual")}>Enter business manually (no API key)</button>
        <form onSubmit={search} className="grid gap-4 border-t border-zinc-800 pt-4 sm:grid-cols-2">
        <label>Search location<input className={inputStyle} value={location} onChange={e => setLocation(e.target.value)} required maxLength={160} disabled={busy} placeholder="Pune, India" /></label>
        <label>Candidate limit<input className={inputStyle} type="number" min={1} max={60} value={count} onChange={e => setCount(Number(e.target.value))} required disabled={busy} /></label>
        <button className={actionStyle} disabled={busy || !location.trim()} type="submit">Search Google Places</button>
        <p className="text-sm text-zinc-400 sm:col-span-2">Search is bounded by the configured Places API request budget. Candidate results are not verified prospects.</p>
        </form>
      </section>
      <p role="status" aria-live="polite" className="text-sm text-zinc-200">{message}</p>
      {candidates.length > 0 && <section className="space-y-3"><h2 className="text-xl font-semibold">Unverified candidates</h2>{candidates.map(candidate => <div key={candidate.placeId} className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
        <div className="min-w-0 break-words"><p className="font-medium">{candidate.name}</p><p className="text-sm text-zinc-400">{candidate.address}</p></div>
        <button type="button" disabled={busy} className={actionStyle} aria-label={`Verify candidate: ${candidate.name}, ${candidate.address}`} onClick={() => beginVerification(candidate)}>Verify candidate</button>
      </div>)}</section>}
      {selected && <form onSubmit={save} className="space-y-3 rounded-lg border border-zinc-700 p-4">
        <h2 ref={verificationHeading} tabIndex={-1} className="text-xl font-semibold">Verify the business</h2>
        <p className="break-words text-sm text-zinc-400">{selected === "manual" ? "Manual entry — no provider lookup." : `Unverified candidate: ${selected.name} — ${selected.address}`}</p>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="block sm:col-span-2">Verified business name<input className={inputStyle} value={verification.verifiedName} onChange={e => field("verifiedName", e.target.value)} maxLength={160} required /></label>
          <label className="block">Verified street address<input className={inputStyle} value={verification.streetAddress} onChange={e => field("streetAddress", e.target.value)} maxLength={240} required placeholder="Street and building or unit if applicable" /></label>
          <label className="block">Verified city<input className={inputStyle} value={verification.city} onChange={e => field("city", e.target.value)} maxLength={120} required /></label>
          <label className="block sm:col-span-2">Independent verification source<input className={inputStyle} value={verification.source} onChange={e => field("source", e.target.value)} maxLength={500} required placeholder="Business website or direct conversation" /></label>
          <label className="block">Observation date<input type="date" className={inputStyle + " min-w-0 scheme-dark"} value={verification.observedOn} onChange={e => field("observedOn", e.target.value)} required /></label>
          <label className="block">Relevance to this offer<select className={inputStyle} value={verification.relevance} onChange={e => field("relevance", e.target.value)} aria-describedby="sales-relevance-help">
            <option value="unknown">Unknown</option><option value="fit">Relevant</option><option value="no_fit">Not a fit</option>
          </select></label>
          <p id="sales-relevance-help" className="text-sm text-zinc-400 sm:col-span-2">Only Relevant can create a draft.</p>
          {selected === "manual" && <label className="block sm:col-span-2">Already-known Google Place ID (optional)<input className={inputStyle} value={verification.placeId} onChange={e => field("placeId", e.target.value)} maxLength={512} autoCapitalize="none" spellCheck={false} aria-describedby="sales-place-id-help" /><span id="sales-place-id-help" className="text-sm text-zinc-400">Use only an ID you already know belongs to this exact business. Do not guess.</span></label>}
          <label className="flex items-start gap-2 sm:col-span-2"><input className="mt-1" type="checkbox" checked={verification.confirmed} onChange={e => field("confirmed", e.target.checked)} />I independently verified the business name, address and relevance. I will check contact rules and permission before sending anything.</label>
        </fieldset>
        <button type="submit" disabled={busy || !verification.confirmed || verification.relevance !== "fit"} className={actionStyle}>Save draft for review</button>
      </form>}
      <PipelineOverview pipeline={pipeline} />
      <section className="space-y-4"><h2 ref={savedHeading} tabIndex={-1} className="text-xl font-semibold">Saved drafts</h2>
        {pipeline.opportunities.length > 0 && <div className="grid gap-3 sm:grid-cols-2">
          <label>Find a business<input type="search" className={inputStyle} value={filter}
            onChange={event => setFilter(event.target.value)} /></label>
          <label>Filter opportunities by offer<select className={inputStyle} value={offerFilter}
            onChange={event => setOfferFilter(event.target.value)}>
            <option value="">All offers</option>
            <option value="print_shop">Print Fast · Shop</option>
            <option value="printer_dealer">Print Fast · Dealer</option>
            {offers.map(offer => <option key={offer.id} value={offer.id}>{offer.name} · all revisions</option>)}
          </select></label>
          <p className="text-sm text-zinc-400 sm:col-span-2" aria-live="polite">{matches.length} matching opportunities. Filters do not change the funnel or totals.</p>
        </div>}
        {drafts.length === 0 && <p className="text-zinc-400">No drafts saved yet.</p>}
        {matches.slice(0, limit).map(opportunity => {
          const index = draftIndex.get(opportunity.draftId);
          const draft = index === undefined ? null : drafts[index];
          const offerLabel = opportunity.offerRevision
            ? `${opportunity.offerName} · v${opportunity.offerRevision}` : opportunity.offerName;
          return <article key={opportunity.draftId} aria-label={`${opportunity.verifiedName} · ${offerLabel}`}
            className="rounded-lg border border-zinc-800 p-4 space-y-3 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">{opportunity.verifiedName}</h3><span className="text-sm text-zinc-400">{offerLabel}</span></div>
          {draft && <p className="text-sm text-zinc-400 break-words">Evidence: {draft.evidence}</p>}
          {opportunity.suppressed || draft?.suppressed ? <p className="text-red-400">Do not contact — draft hidden</p> : draft ? <>
            <button type="button" className={actionStyle} aria-expanded={opened === draft.id} aria-controls={`draft-${draft.id}`} aria-label={`${opened === draft.id ? "Close draft" : "Open saved draft"}: ${draft.verifiedName}`} onClick={() => setOpened(opened === draft.id ? null : draft.id)}>{opened === draft.id ? "Close draft" : "Open saved draft"}</button>
            <div id={`draft-${draft.id}`} hidden={opened !== draft.id} className="space-y-3">
            <p className="font-medium">{draft.subject}</p><p className="whitespace-pre-wrap break-words text-zinc-300">{draft.body}</p>
            <div className="flex flex-wrap gap-2">
            <button type="button" className={actionStyle} disabled={busy} onClick={() => copyDraft(draft)}>Copy draft</button>
            {canIncludePrintFastOverview(draft) && <button type="button" className={actionStyle} disabled={busy} onClick={() => copyDraft(draft, true)}>Copy with public pilot link</button>}
            <button type="button" className={actionStyle + " text-red-300"} disabled={busy} onClick={() => suppress(draft.id)}>Do not contact</button>
            </div></div>
          </> : <p className="text-sm text-zinc-400">Older opportunity · draft outside the latest 200.</p>}
          <OpportunityControls opportunity={opportunity} busy={busy} update={updateOpportunity} />
        </article>;
        })}
        {matches.length > limit && <button type="button" className={actionStyle}
          onClick={() => setLimit(value => value + 100)}>Show more opportunities</button>}
      </section>
    </div>
  </main>;
}
