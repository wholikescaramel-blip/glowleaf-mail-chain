export interface OutboundMail {
  to: string;
  subject: string;
  body: string;
  threadId?: string | null;
}

export interface SentMail {
  messageId: string;
  threadId: string;
}

export interface InboundMail {
  messageId: string;
  threadId: string | null;
  from: string;
  subject: string;
  body: string;
}

/** Transport only. Decisions, guards and templates live elsewhere; only sendEmail() may call send(). */
export interface MailProvider {
  send(mail: OutboundMail): Promise<SentMail>;
  poll(): Promise<InboundMail[]>;
}
