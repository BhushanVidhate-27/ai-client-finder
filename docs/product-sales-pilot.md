# Print Fast sales pilot

Open **Print Fast sales** from the authenticated home screen. For **Website Rebuild**, stay on the home lead-search flow to qualify businesses and prepare rebuild previews. Keep the Print Fast pilot separate from website-rebuild prospecting and from Mapple. This isolated draft-only workflow searches for printing shops or printer/copier dealers. The search respects GOOGLE_PLACES_MAX_PAGES and does not claim search matches are qualified prospects.

Independently verify a business and its relevance, then enter its verified name and verification source. Do not persist raw provider search results in this workflow; follow the applicable provider terms for any use of data. Save one draft per canonical lead and mode. Drafts are deliberately separate from the website transport pipeline, use no website-version claims and cannot initiate delivery. The do-not-contact action records the existing shared lead opt-out and cancels pending followups.

For offline entry, choose **Enter business manually (no API key)**. Enter the independently verified business name, street address, city, source, and observation date. Include the building or unit if it helps identify the storefront. Relevance starts at **Unknown**. Choose **Relevant** and confirm independent verification to save. Use **Open saved draft** to review it later. **Search Google Places** is optional. A **Partial results** notice means a limit, pagination issue, or provider error left some results unread.

Repeat manual entries reuse a lead by normalized name, street address, and city. If you already know the exact Google Place ID, use it consistently to share the existing lead and its do-not-contact status with Places intake. When the ID has no existing record, an exact match to an earlier verified manual entry reuses that lead. If the app finds two separate records, it blocks the save. Review the existing records before drafting or contacting.

The owner must review the message, contact channel, recipient permission and applicable laws before manual contact. No bulk send, messaging API or production deployment is enabled. Product readiness, pricing and partnership terms must be approved before promising them to customers.

## Mobile walkthrough: opportunities and money

Tap **View sales funnel, payments and saved drafts**, then find a business and filter by offer. Shop, Dealer and each reusable offer have separate opportunities. Existing and new drafts start at **Reviewed**. Reopening one keeps its stage, original revision and history. Tap **Stage & payments**, choose Reviewed, Conversation, Demo, Proposal, Won or Lost, then **Save stage**. The funnel counts each opportunity once, including older drafts beyond the latest 200.

Record only money already received or returned. Choose **Payment** or **Refund**, enter the receipt amount (INR by default; `12.50` is stored as 1,250 paise), and supply a unique transaction reference. Reuse that exact reference only to retry the same entry. Changed details are rejected. Each refund needs its own reference and cannot exceed the remaining balance for that opportunity and currency. Check the history and gross payments, refunds and net separately per currency. No money moves, no message is sent, and stages do not change automatically. **Do not contact** hides copy across offers but leaves history and refunds available.

## Reusable offers

Choose **Create a reusable offer** on Product Sales to save a label, search niche, a direct or referral objective, and operator-supplied description. A new revision applies to future drafts. An existing draft remains tied to its original revision and cannot be silently reworded; the UI marks it as reused. The same business can have separate drafts for different offers, but do-not-contact is still global. These records are application data, not GitHub source. Nothing here authorizes sending.

For a new direct Print Fast pilot draft, **Copy with public pilot link** optionally includes the public home page in the clipboard text. **Copy draft** still omits it. No files, private links, or messages are sent; partner drafts and unrelated offers do not get the link.

The synthetic production rehearsal exercises two separate leads: Print Fast draft/review (with stage and transaction updates) and Website Rebuild campaign history with an existing preview fixture and a deployment hold adopted from a mocked Vercel ready receipt. It verifies missing AI does not silently qualify a lead, records no sends, and calls no live providers. It does not prove live website generation.

### Direct Counter walkthrough

Lead with a short walkthrough, not an installer handoff. Use a synthetic two-page PDF, choose duplex and copy count on the customer phone, and show manual payment confirmation and operator approval. Until isolated hosting and a printer are verified, describe this as a walkthrough, not a live deployment. For an approved physical rehearsal, check that the output matches the settings and repeat clicks do not create another print job. Keep the optional overview link secondary and never replace it with a private installer. Nothing sends automatically.
