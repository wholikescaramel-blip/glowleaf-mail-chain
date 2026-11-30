// Turns state-machine actions into guarded emails. Shared by test mode (campaign.ts) and the real tick (tick.ts),
// so there is exactly one implementation of "what an action does". Every send goes through sendEmail().
import type { MailProvider } from "./mail/MailProvider";
import { sendEmail } from "./mail/send";
import type { Action, CreatorTemplate, InvitationCore } from "./machine/types";
import { OutboundBlockedError, type CreatorEmailKind, type EmailKind, type GuardInvitation } from "./outboundGuard";
import type { RosterInvitation } from "./roster/validate";
import * as tpl from "./templates";

/** Mutable working copy of one invitation while we act on it. */
export interface InvitationCtx {
  info: RosterInvitation;
  core: InvitationCore;
  threadId: string | null;
  lastOutbound: string;
  thread: tpl.ThreadLine[];
}

export interface SentRecord {
  invitationId: string | null;
  kind: EmailKind;
  to: string;
  subject: string;
  body: string;
  providerMessageId: string;
  threadId: string;
}

export interface ExecDeps {
  mail: MailProvider;
  log: (invitationId: string | null, type: string, detail: Record<string, unknown>) => void;
  /** Called after each successful send (used to persist messages and to collect emails). */
  onSent?: (r: SentRecord) => void | Promise<void>;
}

const CLOSING: CreatorTemplate[] = ["deal_confirmed", "polite_no", "holding"];

const guardView = (c: InvitationCtx): GuardInvitation => ({
  id: c.info.id, maxFee: c.info.maxFee, state: c.core.state, doNotContact: c.core.doNotContact,
  closingSent: c.core.closingSent, escalationSent: c.core.escalationSent,
  creatorEmail: c.info.creatorEmail, managerEmail: c.info.managerEmail,
});

export const slotsOf = (c: InvitationCtx): tpl.CreatorSlots => ({
  invId: c.info.id, creatorName: c.info.creatorName, campaign: c.info.campaign, product: c.info.product,
  deliverables: c.info.deliverables, postingDeadline: c.info.postingDeadline,
});

/** The one place that calls sendEmail(). A blocked or failed send is logged and returns null, never throws. */
export async function guardedSend(
  deps: ExecDeps, c: InvitationCtx | null, kind: EmailKind, to: string, m: tpl.Rendered, threadId?: string | null,
) {
  try {
    const sent = await sendEmail({
      provider: deps.mail, kind, invitation: c ? guardView(c) : null, to, subject: m.subject, body: m.body, threadId,
      log: (type, detail) => deps.log(c?.info.id ?? null, type, detail),
    });
    await deps.onSent?.({
      invitationId: c?.info.id ?? null, kind, to, subject: m.subject, body: m.body,
      providerMessageId: sent.messageId, threadId: sent.threadId,
    });
    return sent;
  } catch (e) {
    if (!(e instanceof OutboundBlockedError)) {
      deps.log(c?.info.id ?? null, "send_failed", { kind, message: e instanceof Error ? e.message : String(e) });
    }
    return null;
  }
}

export async function sendCreator(c: InvitationCtx, deps: ExecDeps, template: CreatorTemplate | "invite", fee: number | null) {
  const m = template === "invite" ? tpl.invite(slotsOf(c), fee!) : tpl.renderCreatorTemplate(template, slotsOf(c), fee);
  const kind: CreatorEmailKind = template;
  const sent = await guardedSend(deps, c, kind, c.info.creatorEmail, m, c.threadId);
  if (!sent) return false;
  c.threadId = sent.threadId;
  c.lastOutbound = m.body;
  c.thread.push({ direction: "OUT", text: m.body });
  if (template !== "invite" && CLOSING.includes(template)) c.core.closingSent = true;
  return true;
}

export async function executeActions(c: InvitationCtx, deps: ExecDeps, actions: Action[], replyText: string) {
  for (const a of actions) {
    if (a.type === "SEND_CREATOR") {
      await sendCreator(c, deps, a.template, a.fee);
      continue;
    }
    const m = tpl.escalation({
      invId: c.info.id, creatorName: c.info.creatorName, creatorEmail: c.info.creatorEmail,
      campaign: c.info.campaign, product: c.info.product, reason: a.reason, creatorRequest: replyText,
      thread: c.thread, feeOnTable: c.core.offeredFee, standardFee: c.info.standardFee, maxFee: c.info.maxFee,
    });
    if (await guardedSend(deps, c, "escalation", c.info.managerEmail, m)) {
      c.core.escalationSent = true;
      deps.log(c.info.id, "escalated", { reason: a.reason });
    }
  }
}
