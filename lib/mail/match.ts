import type { InboundMail } from "./MailProvider";

const ID_IN_SUBJECT = /\[(INV-[A-Za-z0-9_-]+)\]/i;

/**
 * Which invitation does this inbound mail belong to? By stored thread ID first, then by [INV-xxx] in the subject.
 * The sender must also be that invitation's creator, so a stranger quoting an invite ID cannot steer a negotiation.
 */
export function matchInvitation<T extends { id: string; threadId: string | null; creatorEmail: string }>(
  mail: InboundMail,
  invitations: T[],
): T | null {
  const from = mail.from.trim().toLowerCase();
  const byThread = mail.threadId ? invitations.find((i) => i.threadId === mail.threadId) : undefined;
  const subjectId = mail.subject.match(ID_IN_SUBJECT)?.[1]?.toUpperCase();
  const bySubject = subjectId ? invitations.find((i) => i.id.toUpperCase() === subjectId) : undefined;
  const hit = byThread ?? bySubject ?? null;
  return hit && hit.creatorEmail.trim().toLowerCase() === from ? hit : null;
}
