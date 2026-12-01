// Gmail adapter behind MailProvider. Transport only: it never decides anything and is reachable
// for sending only through sendEmail(). Dedupe is by provider message ID (the caller stores it UNIQUE).
import { google } from "googleapis";
import type { InboundMail, MailProvider, OutboundMail, PollOptions, SentMail } from "./MailProvider";

/** The few Gmail calls we use, so the adapter can be tested without the network. */
export interface GmailLike {
  send(raw: string, threadId?: string | null): Promise<{ id: string; threadId: string }>;
  list(query: string, pageToken?: string): Promise<{ items: { id: string; threadId: string }[]; next?: string }>;
  get(id: string): Promise<GmailMessage>;
}

export interface GmailMessage {
  id: string;
  threadId: string;
  headers: Record<string, string>; // lower-cased names
  plainText: string | null;
  htmlText: string | null;
}

const noCrlf = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** RFC 2822 message, UTF-8, base64url for the Gmail API. Header values cannot carry CR/LF (no header injection). */
export function buildRawMessage(from: string, mail: OutboundMail): string {
  const subject = noCrlf(mail.subject);
  const encodedSubject = isAscii(subject) ? subject : `=?UTF-8?B?${b64(subject)}?=`;
  const bodyB64 = b64(mail.body).replace(/(.{76})/g, "$1\r\n");
  const lines = [
    `From: ${noCrlf(from)}`,
    `To: ${noCrlf(mail.to)}`,
    `Subject: ${encodedSubject}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    bodyB64,
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

/** Drop quoted history so the classifier reads only what the creator just wrote. */
export function stripQuoted(text: string): string {
  const out: string[] = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^On .{5,200}wrote:\s*$/i.test(line.trim()) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim())) break;
    if (line.trim().startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n");
}

export function extractAddress(from: string): string {
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

export function toInbound(m: GmailMessage): InboundMail {
  const body = stripQuoted(m.plainText ?? (m.htmlText ? htmlToText(m.htmlText) : ""));
  return {
    messageId: m.id,
    threadId: m.threadId || null,
    from: extractAddress(m.headers["from"] ?? ""),
    subject: noCrlf(m.headers["subject"] ?? ""),
    body,
  };
}

export class GmailProvider implements MailProvider {
  constructor(private api: GmailLike, private sender: string, private lookbackDays = 7) {}

  async send(mail: OutboundMail): Promise<SentMail> {
    const res = await this.api.send(buildRawMessage(this.sender, mail), mail.threadId);
    return { messageId: res.id, threadId: res.threadId };
  }

  /**
   * Inbox messages from others in the lookback window. Listing ids is cheap; downloading each message is not (a whole
   * mailbox re-downloaded every minute exhausts Gmail's per-minute quota). So only messages inside our own threads that
   * we have not stored yet are downloaded. Idempotent: the caller still dedupes by messageId.
   */
  async poll(opts: PollOptions = {}): Promise<InboundMail[]> {
    const me = this.sender.toLowerCase();
    const query = `in:inbox -from:${me} newer_than:${this.lookbackDays}d`;
    const wanted: string[] = [];
    let token: string | undefined;
    for (let page = 0; page < 5; page++) {
      const r = await this.api.list(query, token);
      for (const m of r.items) {
        if (opts.knownIds?.has(m.id)) continue;
        if (opts.threadIds && !opts.threadIds.has(m.threadId)) continue;
        wanted.push(m.id);
      }
      if (!r.next) break;
      token = r.next;
    }
    const out: InboundMail[] = [];
    for (const id of wanted) {
      const inbound = toInbound(await this.api.get(id));
      if (inbound.from !== me) out.push(inbound);
    }
    return out;
  }
}

// ---- Real Gmail API wrapper (googleapis, OAuth2 refresh token) ----

type Part = { mimeType?: string | null; body?: { data?: string | null } | null; parts?: Part[] | null };

function findPart(p: Part | undefined | null, mime: string): string | null {
  if (!p) return null;
  if (p.mimeType === mime && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
  for (const c of p.parts ?? []) {
    const r = findPart(c, mime);
    if (r !== null) return r;
  }
  return null;
}

export function createGmailApi(env: Record<string, string | undefined> = process.env): GmailLike {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
    throw new Error("Gmail mode needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN.");
  }
  const auth = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: GOOGLE_REFRESH_TOKEN }); // access tokens are refreshed automatically
  const gmail = google.gmail({ version: "v1", auth });
  return {
    async send(raw, threadId) {
      const r = await gmail.users.messages.send({ userId: "me", requestBody: { raw, ...(threadId ? { threadId } : {}) } });
      return { id: r.data.id!, threadId: r.data.threadId! };
    },
    async list(q, pageToken) {
      const r = await gmail.users.messages.list({ userId: "me", q, pageToken, maxResults: 100 });
      return {
        items: (r.data.messages ?? []).filter((m) => m.id).map((m) => ({ id: m.id!, threadId: m.threadId ?? "" })),
        next: r.data.nextPageToken ?? undefined,
      };
    },
    async get(id) {
      const r = await gmail.users.messages.get({ userId: "me", id, format: "full" });
      const headers: Record<string, string> = {};
      for (const h of r.data.payload?.headers ?? []) if (h.name) headers[h.name.toLowerCase()] = h.value ?? "";
      const payload = r.data.payload as Part | undefined;
      return {
        id: r.data.id!, threadId: r.data.threadId ?? "", headers,
        plainText: findPart(payload, "text/plain"), htmlText: findPart(payload, "text/html"),
      };
    },
  };
}

export function createGmailProvider(env: Record<string, string | undefined> = process.env): GmailProvider {
  if (!env.GMAIL_SENDER) throw new Error("Gmail mode needs GMAIL_SENDER.");
  return new GmailProvider(createGmailApi(env), env.GMAIL_SENDER);
}
