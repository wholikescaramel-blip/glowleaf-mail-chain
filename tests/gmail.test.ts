import { describe, expect, it } from "vitest";
import { buildRawMessage, extractAddress, GmailProvider, stripQuoted, toInbound, type GmailLike, type GmailMessage } from "../lib/mail/gmail";
import { matchInvitation } from "../lib/mail/match";
import { getMailProvider } from "../lib/mail";
import { FakeMailProvider } from "../lib/mail/fake";
import { sendEmail } from "../lib/mail/send";

const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");

function msg(over: Partial<GmailMessage> & { from?: string; subject?: string }): GmailMessage {
  return {
    id: over.id ?? "m1", threadId: over.threadId ?? "t1",
    headers: { from: over.from ?? "Asha <asha@example.com>", subject: over.subject ?? "Re: [INV-001] Collaboration with Glowleaf" },
    plainText: "plainText" in over ? over.plainText! : "Sounds good", htmlText: over.htmlText ?? null,
  };
}

class FakeGmail implements GmailLike {
  sent: { raw: string; threadId?: string | null }[] = [];
  messages = new Map<string, GmailMessage>();
  queries: string[] = [];
  async send(raw: string, threadId?: string | null) {
    this.sent.push({ raw, threadId });
    return { id: `g${this.sent.length}`, threadId: threadId ?? `thread-${this.sent.length}` };
  }
  gets: string[] = [];
  async list(q: string, token?: string) {
    this.queries.push(q);
    const all = [...this.messages.values()].map((m) => ({ id: m.id, threadId: m.threadId }));
    return token ? { items: all.slice(2) } : { items: all.slice(0, 2), next: all.length > 2 ? "p2" : undefined };
  }
  async get(id: string) { this.gets.push(id); return this.messages.get(id)!; }
}

describe("buildRawMessage", () => {
  it("builds a UTF-8 RFC 2822 message", () => {
    const text = decode(buildRawMessage("Glowleaf <g@x.com>", { to: "a@b.com", subject: "[INV-001] Hi", body: "Fee ₹12,000" }));
    expect(text).toContain("To: a@b.com\r\nSubject: [INV-001] Hi\r\n");
    expect(text).toContain("Content-Type: text/plain; charset=UTF-8");
    const bodyB64 = text.split("\r\n\r\n")[1].replace(/\r\n/g, "");
    expect(Buffer.from(bodyB64, "base64").toString("utf8")).toBe("Fee ₹12,000");
  });

  it("encodes non-ASCII subjects and cannot be used for header injection", () => {
    const text = decode(buildRawMessage("g@x.com", { to: "a@b.com\r\nBcc: evil@x.com", subject: "[INV-001] ₹\r\nBcc: evil@x.com", body: "x" }));
    expect(text).not.toMatch(/\r\nBcc:/);
    expect(text).toMatch(/Subject: =\?UTF-8\?B\?/);
  });
});

describe("inbound parsing", () => {
  it("strips quoted history so we only classify the new text", () => {
    const t = "Yes, 12k works\n\nOn Mon, 7 Dec 2026 at 10:00, Glowleaf <g@x.com> wrote:\n> Fee: ₹10,000\n> reply yes";
    expect(stripQuoted(t)).toBe("Yes, 12k works");
    expect(stripQuoted("ok\n> quoted 99999\nthanks")).toBe("ok\nthanks");
  });

  it("extracts the sender address and falls back to HTML", () => {
    expect(extractAddress("Asha K <Asha@Example.com>")).toBe("asha@example.com");
    const i = toInbound(msg({ plainText: null as never, htmlText: "<div>Haan&nbsp;chalega<br>thanks</div>" }));
    expect(i.body).toContain("Haan chalega");
    expect(i).toMatchObject({ messageId: "m1", threadId: "t1", from: "asha@example.com" });
  });
});

describe("GmailProvider", () => {
  it("sends through the API, keeping the thread ID", async () => {
    const api = new FakeGmail();
    const p = new GmailProvider(api, "g@x.com");
    const first = await p.send({ to: "a@b.com", subject: "[INV-001] Hi", body: "x" });
    const second = await p.send({ to: "a@b.com", subject: "[INV-001] Again", body: "y", threadId: first.threadId });
    expect(second.threadId).toBe(first.threadId);
    expect(api.sent[1].threadId).toBe(first.threadId);
  });

  it("polls across pages, skips our own mail, and returns stable message IDs for dedupe", async () => {
    const api = new FakeGmail();
    api.messages.set("a", msg({ id: "a" }));
    api.messages.set("b", msg({ id: "b", from: "g@x.com" })); // our own
    api.messages.set("c", msg({ id: "c", from: "Ravi <ravi@example.com>", subject: "Re: [INV-002] x" }));
    const p = new GmailProvider(api, "G@x.com");
    const first = (await p.poll()).map((m) => m.messageId);
    const second = (await p.poll()).map((m) => m.messageId);
    expect(first).toEqual(["a", "c"]);
    expect(second).toEqual(first); // same IDs every time: the caller's UNIQUE(provider_message_id) makes handling idempotent
    expect(api.queries[0]).toContain("in:inbox -from:g@x.com");
  });

  it("downloads only new messages in our own threads (a whole mailbox every minute exhausts Gmail's quota)", async () => {
    const api = new FakeGmail();
    api.messages.set("a", msg({ id: "a", threadId: "t-ours" }));
    api.messages.set("b", msg({ id: "b", threadId: "t-stranger", from: "Someone <someone@example.com>", subject: "newsletter" }));
    api.messages.set("c", msg({ id: "c", threadId: "t-ours" }));
    api.messages.set("d", msg({ id: "d", threadId: "t-other-spam" }));
    const p = new GmailProvider(api, "g@x.com");
    const got = await p.poll({ threadIds: new Set(["t-ours"]), knownIds: new Set(["a"]) });
    expect(got.map((m) => m.messageId)).toEqual(["c"]);
    expect(api.gets).toEqual(["c"]); // "a" already stored, "b" and "d" are not ours: never downloaded
    api.gets.length = 0;
    expect(await p.poll({ threadIds: new Set() })).toEqual([]);
    expect(api.gets).toEqual([]);
  });

  it("is only reachable for sending through the guarded sendEmail()", async () => {
    const api = new FakeGmail();
    const provider = new GmailProvider(api, "g@x.com");
    await expect(
      sendEmail({ provider, kind: "reminder", invitation: null, to: "a@b.com", subject: "[INV-001] x", body: "x" }),
    ).rejects.toThrow(); // creator email without an invitation is refused before Gmail is touched
    expect(api.sent).toHaveLength(0);
  });
});

describe("matchInvitation", () => {
  const invs = [
    { id: "INV-001", threadId: "t1", creatorEmail: "asha@example.com" },
    { id: "INV-002", threadId: "t2", creatorEmail: "ravi@example.com" },
  ];
  const mail = (over: object) => ({ messageId: "m", threadId: null, from: "asha@example.com", subject: "hi", body: "", ...over });

  it("matches by thread, then by [INV-xxx] in the subject", () => {
    expect(matchInvitation(mail({ threadId: "t1" }), invs)?.id).toBe("INV-001");
    expect(matchInvitation(mail({ subject: "Re: [inv-001] Collaboration" }), invs)?.id).toBe("INV-001");
  });

  it("ignores mail that matches nothing or comes from someone other than the creator", () => {
    expect(matchInvitation(mail({ subject: "hello" }), invs)).toBeNull();
    expect(matchInvitation(mail({ threadId: "t1", from: "stranger@evil.com" }), invs)).toBeNull();
    expect(matchInvitation(mail({ subject: "[INV-002] x" }), invs)).toBeNull(); // asha cannot answer for ravi
  });
});

describe("getMailProvider", () => {
  it("defaults to the fake provider and demands credentials for gmail mode", () => {
    expect(getMailProvider({})).toBeInstanceOf(FakeMailProvider);
    expect(() => getMailProvider({ MAIL_MODE: "gmail", GMAIL_SENDER: "g@x.com" })).toThrow(/GOOGLE_CLIENT_ID/);
  });
});
