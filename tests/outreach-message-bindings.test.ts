import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { bindVerifiedOutboundMessage, resolveVerifiedOutboundMessage } from "@/lib/data/outreach-message-bindings";

beforeEach(() => resetDatabase(getDb()));
function seed(id: string, provider = "resend", status = "sent") {
  getDb().prepare("INSERT INTO outreach_sends(id,lead_id,draft_id,recipient_email,draft_hash,idempotency_key,decision,status,provider,message_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(id,id,id,"test@example.invalid","hash",id,"SEND",status,provider,"provider-"+id,"2026-12-01","2026-12-01");
}
describe("verified outbound message bindings", () => {
  it("persists exact mappings and rejects conflicting identifiers", async () => {
    seed("a"); seed("b");
    expect(bindVerifiedOutboundMessage("a","<a@example.invalid>")).toBe(true);
    expect(bindVerifiedOutboundMessage("a","<a@example.invalid>")).toBe(true);
    expect(bindVerifiedOutboundMessage("b","<a@example.invalid>")).toBe(false);
    expect(bindVerifiedOutboundMessage("a","<b@example.invalid>")).toBe(false);
    expect(await resolveVerifiedOutboundMessage("<a@example.invalid>")).toEqual({provider:"resend",originalMessageId:"provider-a"});
    expect(await resolveVerifiedOutboundMessage("<b@example.invalid>")).toBeNull();
  });
  it("rejects mock, failed, unknown and malformed bindings", async () => {
    seed("mock","mock"); seed("failed","resend","failed"); seed("real");
    for (const id of ["mock","failed","unknown"]) expect(bindVerifiedOutboundMessage(id,"<x@example.invalid>")).toBe(false);
    expect(bindVerifiedOutboundMessage("real","provider-real")).toBe(false);
    expect(await resolveVerifiedOutboundMessage("<x@example.invalid>")).toBeNull();
  });
});
