import type { InboundMail, MailProvider, OutboundMail, PollOptions, SentMail } from "./MailProvider";

/** In-memory provider for tests and test mode. Records everything sent; inbound mail is queued by the caller. */
export class FakeMailProvider implements MailProvider {
  readonly sent: (OutboundMail & SentMail)[] = [];
  private inbox: InboundMail[] = [];
  private n = 0;

  async send(mail: OutboundMail): Promise<SentMail> {
    const n = ++this.n;
    const out: SentMail = { messageId: `fake-msg-${n}`, threadId: mail.threadId ?? `fake-thread-${n}` };
    this.sent.push({ ...mail, ...out });
    return out;
  }

  deliver(mail: InboundMail) {
    this.inbox.push(mail);
  }

  async poll(_opts?: PollOptions): Promise<InboundMail[]> {
    const out = this.inbox;
    this.inbox = [];
    return out;
  }
}
