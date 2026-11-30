// sendEmail() is the ONLY path to MailProvider.send(). No code may bypass the outbound guard.
import { checkOutbound, OutboundBlockedError, type EmailKind, type GuardInvitation } from "../outboundGuard";
import type { MailProvider, SentMail } from "./MailProvider";

export interface SendRequest {
  provider: MailProvider;
  kind: EmailKind;
  /** The invitation the email belongs to (null only for the run-level summary and rejection emails). */
  invitation: GuardInvitation | null;
  to: string;
  subject: string;
  body: string;
  threadId?: string | null;
  /** Audit hook: called with a guard_blocked or email_sent event. */
  log?: (type: "email_sent" | "guard_blocked", detail: Record<string, unknown>) => void;
}

export async function sendEmail(req: SendRequest): Promise<SentMail> {
  const { provider, kind, invitation, to, subject, body, threadId, log } = req;
  try {
    checkOutbound(invitation, { kind, to, subject, body });
  } catch (e) {
    if (e instanceof OutboundBlockedError) {
      log?.("guard_blocked", { kind, to, subject, code: e.code, message: e.message });
    }
    throw e;
  }
  const sent = await provider.send({ to, subject, body, threadId });
  log?.("email_sent", { kind, to, subject, messageId: sent.messageId });
  return sent;
}
