// Runs a whole campaign in memory against any MailProvider, on a virtual clock.
// Used by test-mode /api/run and the end-to-end tests. All decisions come from the state machine;
// this file only wires classification, templates, the guarded send path and timers around it.
import type { ClassifierResult } from "./classify/schema";
import { verifyClassification } from "./classify/verify";
import { FakeMailProvider } from "./mail/fake";
import type { MailProvider } from "./mail/MailProvider";
import { briefTerms } from "./brief";
import { executeActions, guardedSend, sendCreator, type ExecDeps, type InvitationCtx } from "./actions";
import { transition } from "./machine/transition";
import {
  isTerminal, newInvitationCore,
  type Event, type TerminalState,
} from "./machine/types";
import type { RosterInvitation } from "./roster/validate";
import { buildSummary } from "./summary";
import { dueTimerEvent, type TimingConfig } from "./timing";

export interface ClassifyInput {
  ourLastMessage: string;
  offeredFee: number;
  standardFee: number;
  maxFee: number;
  replyText: string;
}
/** Throws if the classifier is unavailable (rate limit, outage): the reply is then left unprocessed. */
export type Classify = (input: ClassifyInput) => Promise<ClassifierResult>;

export interface ReplyInput {
  inviteId: string;
  text: string;
  /** Provider message ID. Replies with a repeated ID are processed once. Auto-generated if omitted. */
  messageId?: string;
}

export interface EventRecord {
  invitationId: string | null;
  type: string;
  atMin: number;
  detail: Record<string, unknown>;
}

export interface CampaignResult {
  summary: { subject: string; body: string };
  invitations: {
    id: string; state: TerminalState; agreedFee: number | null;
    counterUsed: boolean; clarifyUsed: boolean; reminderSent: boolean; doNotContact: boolean; escalationReason: string | null;
  }[];
  emails: { to: string; subject: string; body: string }[];
  events: EventRecord[];
  warnings: string[];
  summarySentAtMin: number;
}

type Rec = InvitationCtx;

export async function runCampaign(args: {
  invitations: RosterInvitation[];
  replies?: ReplyInput[];
  classify: Classify;
  timing: TimingConfig;
  mail?: MailProvider;
}): Promise<CampaignResult> {
  const mail = args.mail ?? new FakeMailProvider();
  const events: EventRecord[] = [];
  const warnings: string[] = [];
  const emails: CampaignResult["emails"] = [];
  let clock = 0; // minutes since upload (virtual)

  const recs = new Map<string, Rec>();
  for (const info of args.invitations) {
    recs.set(info.id, {
      info,
      core: newInvitationCore({ id: info.id, standardFee: info.standardFee, maxFee: info.maxFee, brief: briefTerms(info) }),
      thread: [], threadId: null, lastOutbound: "",
    });
  }
  const log = (invitationId: string | null, type: string, detail: Record<string, unknown> = {}) =>
    events.push({ invitationId, type, atMin: clock, detail });

  const deps: ExecDeps = {
    mail,
    log: (id, type, detail) => log(id, type, detail),
    onSent: (r) => { emails.push({ to: r.to, subject: r.subject, body: r.body }); },
  };

  async function step(r: Rec, event: Event, replyText = "", d: ExecDeps = deps) {
    const before = r.core.state;
    const { next, actions } = transition(r.core, event);
    r.core = next;
    if (next.state !== before) d.log(r.info.id, "state_changed", { from: before, to: next.state, trigger: event.type });
    await executeActions(r, d, actions, replyText);
  }

  // ---- t = 0: invitations go out (R1: exactly the standard fee) ----
  for (const r of recs.values()) await sendCreator(r, deps, "invite", r.info.standardFee);

  // ---- Creators reply, in order, per invitation ----
  const queues = new Map<string, ReplyInput[]>();
  for (const rep of args.replies ?? []) {
    if (!recs.has(rep.inviteId)) {
      warnings.push(`Ignored a reply for unknown invitation ${rep.inviteId}.`);
      continue;
    }
    queues.set(rep.inviteId, [...(queues.get(rep.inviteId) ?? []), rep]);
  }
  // Invitations never depend on each other, so their reply chains run in parallel (6 at a time). Each chain buffers its
  // own emails and events; they are merged afterwards in the original order, so the output is identical to a serial run.
  const seenMessages = new Set<string>();
  let auto = 0;
  interface Chain { id: string; items: { rep: ReplyInput; messageId: string; dup: boolean }[]; emails: CampaignResult["emails"]; events: EventRecord[] }
  const chains: Chain[] = [...queues].map(([id, queue]) => ({
    id, emails: [], events: [],
    items: queue.map((rep) => {
      const messageId = rep.messageId ?? `sim-reply-${++auto}`;
      const dup = seenMessages.has(messageId);
      seenMessages.add(messageId);
      return { rep, messageId, dup };
    }),
  }));

  async function runChain(c: Chain) {
    const r = recs.get(c.id)!;
    const d: ExecDeps = {
      mail,
      log: (id, type, detail) => void c.events.push({ invitationId: id, type, atMin: 0, detail }),
      onSent: (x) => { c.emails.push({ to: x.to, subject: x.subject, body: x.body }); },
    };
    for (const { rep, messageId, dup } of c.items) {
      if (dup) {
        d.log(c.id, "duplicate_reply_ignored", { messageId });
        continue;
      }
      let raw: ClassifierResult;
      try {
        raw = await args.classify({
          ourLastMessage: r.lastOutbound, offeredFee: r.core.offeredFee,
          standardFee: r.info.standardFee, maxFee: r.info.maxFee, replyText: rep.text,
        });
      } catch (e) {
        // Do not guess: leave the message unprocessed. In test mode it is simply treated as silence.
        d.log(c.id, "classifier_unavailable", { messageId, message: e instanceof Error ? e.message : String(e) });
        continue;
      }
      const result = verifyClassification(raw, rep.text);
      r.thread.push({ direction: "IN", text: rep.text });
      d.log(c.id, "reply_classified", { messageId, text: rep.text, classifier: raw, verified: result });
      await step(r, { type: "REPLY", result }, rep.text, d);
    }
  }

  let nextChain = 0;
  await Promise.all(Array.from({ length: Math.min(6, chains.length) }, async () => {
    while (nextChain < chains.length) await runChain(chains[nextChain++]);
  }));
  for (const c of chains) {
    events.push(...c.events);
    emails.push(...c.emails);
  }

  // ---- Timers: tick at each threshold until every invitation is terminal ----
  const allDone = () => [...recs.values()].every((r) => isTerminal(r.core.state));
  const marks = [...new Set([args.timing.reminderAfterMin, args.timing.noResponseAfterMin, args.timing.forceCloseAfterMin])].sort((a, b) => a - b);
  for (const mark of marks) {
    if (allDone()) break;
    clock = mark;
    for (const r of recs.values()) {
      const due = dueTimerEvent(r.core, clock, args.timing);
      if (due) await step(r, due);
    }
  }
  if (!allDone()) {
    // Defensive: a misconfigured timing config must still never leave anything in progress.
    clock = Math.max(clock, args.timing.forceCloseAfterMin);
    for (const r of recs.values()) if (!isTerminal(r.core.state)) await step(r, { type: "FORCE_CLOSE" });
  }

  // ---- Summary: exactly once ----
  const rows = [...recs.values()].map((r) => ({ id: r.info.id, state: r.core.state as TerminalState, agreedFee: r.core.agreedFee }));
  const summary = buildSummary(rows);
  const managerTo = args.invitations[0]?.managerEmail;
  if (managerTo) {
    await guardedSend(deps, null, "summary", managerTo, summary);
    log(null, "summary_sent", { atMin: clock });
  }

  return {
    summary,
    invitations: [...recs.values()].map((r) => ({
      id: r.info.id, state: r.core.state as TerminalState, agreedFee: r.core.agreedFee,
      counterUsed: r.core.counterUsed, clarifyUsed: r.core.clarifyUsed, reminderSent: r.core.reminderSent,
      doNotContact: r.core.doNotContact, escalationReason: r.core.escalationReason,
    })),
    emails, events, warnings, summarySentAtMin: clock,
  };
}
