// Orchestration for the live flow. Stateless and time-based: every call asks "what is due now?" and does only that.
// Safe to run twice, or concurrently: invitation rows are locked (FOR UPDATE SKIP LOCKED), inbound messages are
// deduped by UNIQUE(provider_message_id), the "once" rules are columns, and the summary is claimed under a run lock
// guarded by summary_sent_at IS NULL.
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { briefTerms } from "./brief";
import { executeActions, guardedSend, sendCreator, type ExecDeps, type InvitationCtx, type SentRecord } from "./actions";
import type { Classify } from "./campaign";
import { verifyClassification } from "./classify/verify";
import type { Db } from "./db/client";
import { events, invitations, messages, runs } from "./db/schema";
import { matchInvitation } from "./mail/match";
import type { MailProvider } from "./mail/MailProvider";
import { transition } from "./machine/transition";
import { isTerminal, type InvitationCore, type State, type TerminalState } from "./machine/types";
import type { RosterInvitation } from "./roster/validate";
import { buildSummary } from "./summary";
import type { ThreadLine } from "./templates";
import { dueTimerEvent, type TimingConfig } from "./timing";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type InvRow = typeof invitations.$inferSelect;

export interface TickDeps {
  db: Db;
  mail: MailProvider;
  classify: Classify;
  timing: TimingConfig;
  now?: () => Date;
}

export interface TickReport {
  invitesSent: number;
  ingested: number;
  processed: number;
  deferred: number; // classifier unavailable: left unprocessed, retried later
  timerEvents: number;
  summariesSent: number;
  /** Set when Gmail could not be read this round (rate limit, outage). The rest of the tick still ran. */
  pollError: string | null;
}

/** Time the reply-processing phase may use per tick, leaving room for timers and the summary within the 60s limit. */
export const MESSAGE_BUDGET_MS = 40_000;

const minutes = (a: Date, b: Date) => (a.getTime() - b.getTime()) / 60000;

/** 30s, 60s, 120s ... capped at 10 minutes. */
export const backoffMs = (attempts: number) => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 600_000);

// ---------- row <-> working copy ----------

const infoOf = (r: InvRow): RosterInvitation => ({
  id: r.id, creatorId: r.creatorId, creatorName: r.creatorName, creatorEmail: r.creatorEmail, niche: r.niche,
  campaign: r.campaign, product: r.product, deliverables: r.deliverables, postingDeadline: r.postingDeadline,
  managerEmail: r.managerEmail, standardFee: r.standardFee, maxFee: r.maxFee,
});

const coreOf = (r: InvRow): InvitationCore => ({
  id: r.id, standardFee: r.standardFee, maxFee: r.maxFee, state: r.state as State, agreedFee: r.agreedFee,
  offeredFee: r.offeredFee, lastStatedFee: r.lastStatedFee, counterUsed: r.counterUsed, clarifyUsed: r.clarifyUsed,
  reminderSent: r.reminderSent, doNotContact: r.doNotContact, escalationSent: r.escalationSent,
  closingSent: r.closingSent, hasReplied: r.hasReplied, creativeAsk: r.creativeAsk, escalationReason: r.escalationReason,
  brief: briefTerms(infoOf(r)),
});

async function loadThread(tx: Tx, runId: string, invId: string): Promise<{ thread: ThreadLine[]; lastOutbound: string }> {
  const rows = await tx.select().from(messages).where(and(eq(messages.runId, runId), eq(messages.invitationId, invId))).orderBy(asc(messages.id));
  const creatorFacing = rows.filter((m) => !(m.direction === "OUT" && m.subject.startsWith("ESCALATION")));
  const lastOut = [...creatorFacing].reverse().find((m) => m.direction === "OUT");
  return {
    thread: creatorFacing.map((m) => ({ direction: m.direction as "IN" | "OUT", text: m.body })),
    lastOutbound: lastOut?.body ?? "",
  };
}

async function ctxOf(tx: Tx, row: InvRow): Promise<InvitationCtx> {
  const { thread, lastOutbound } = await loadThread(tx, row.runId, row.id);
  return { info: infoOf(row), core: coreOf(row), threadId: row.gmailThreadId, lastOutbound, thread };
}

/** A unit of work on one locked invitation: collects events and persists sent mail in the same transaction. */
function txDeps(tx: Tx, runId: string, mail: MailProvider, now: Date) {
  const pending: { invitationId: string | null; type: string; detail: Record<string, unknown> }[] = [];
  let sentAny = false;
  const deps: ExecDeps = {
    mail,
    log: (invitationId, type, detail) => void pending.push({ invitationId, type, detail }),
    onSent: async (r: SentRecord) => {
      sentAny = true;
      if (!r.invitationId) return; // run-level mail (summary) has no invitation row
      await tx.insert(messages).values({
        runId, invitationId: r.invitationId, direction: "OUT", providerMessageId: r.providerMessageId,
        subject: r.subject, body: r.body, createdAt: now, processedAt: now,
      }).onConflictDoNothing();
    },
  };
  return {
    deps,
    sentAny: () => sentAny,
    flush: async () => {
      if (pending.length) await tx.insert(events).values(pending.map((p) => ({ runId, invitationId: p.invitationId, type: p.type, detail: p.detail, createdAt: now })));
    },
  };
}

async function save(tx: Tx, runId: string, c: InvitationCtx, now: Date, sentAny: boolean, extra: Partial<InvRow> = {}) {
  const k = c.core;
  await tx.update(invitations).set({
    state: k.state, agreedFee: k.agreedFee, offeredFee: k.offeredFee, lastStatedFee: k.lastStatedFee,
    counterUsed: k.counterUsed, clarifyUsed: k.clarifyUsed, reminderSent: k.reminderSent, doNotContact: k.doNotContact,
    escalationSent: k.escalationSent, closingSent: k.closingSent, hasReplied: k.hasReplied, creativeAsk: k.creativeAsk, escalationReason: k.escalationReason,
    gmailThreadId: c.threadId, ...(sentAny ? { lastOutboundAt: now } : {}), ...extra,
  }).where(and(eq(invitations.runId, runId), eq(invitations.id, c.info.id)));
}

/** Lock one invitation row; null if another tick holds it (that tick will do the work). */
async function lockInvitation(tx: Tx, runId: string, invId: string): Promise<InvRow | null> {
  const [row] = await tx.select().from(invitations)
    .where(and(eq(invitations.runId, runId), eq(invitations.id, invId)))
    .for("update", { skipLocked: true });
  return row ?? null;
}

// ---------- start a run ----------

export async function startRun(db: Db, args: {
  invitations: RosterInvitation[]; fileName?: string | null; timing: TimingConfig; now?: Date; id?: string;
}): Promise<string> {
  const now = args.now ?? new Date();
  const id = args.id ?? crypto.randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(runs).values({
      id, createdAt: now, deadlineAt: new Date(now.getTime() + args.timing.hardDeadlineMin * 60000),
      status: "RUNNING", sourceFileName: args.fileName ?? null,
    });
    await tx.insert(invitations).values(args.invitations.map((i, position) => ({
      runId: id, position, ...i, state: "PENDING" as const, offeredFee: i.standardFee, lastStatedFee: i.standardFee,
    })));
    await tx.insert(events).values({ runId: id, invitationId: null, type: "run_started", detail: { invitations: args.invitations.length }, createdAt: now });
  });
  return id;
}

// ---------- tick phases ----------

async function sendPendingInvites(d: TickDeps, now: Date): Promise<number> {
  const due = await d.db.select({ runId: invitations.runId, id: invitations.id }).from(invitations)
    .innerJoin(runs, eq(runs.id, invitations.runId))
    .where(and(eq(runs.status, "RUNNING"), eq(invitations.inviteSent, false)))
    .orderBy(asc(invitations.position));
  let sent = 0;
  for (const { runId, id } of due) {
    await d.db.transaction(async (tx) => {
      const row = await lockInvitation(tx, runId, id);
      if (!row || row.inviteSent) return;
      const c = await ctxOf(tx, row);
      const w = txDeps(tx, runId, d.mail, now);
      const ok = await sendCreator(c, w.deps, "invite", c.info.standardFee); // R1: exactly the standard fee
      if (ok) {
        await save(tx, runId, c, now, true, { inviteSent: true });
        sent++;
      }
      await w.flush();
    });
  }
  return sent;
}

async function ingest(d: TickDeps, now: Date): Promise<{ count: number; pollError: string | null }> {
  const active = await d.db.select({
    runId: invitations.runId, id: invitations.id, threadId: invitations.gmailThreadId, creatorEmail: invitations.creatorEmail,
  }).from(invitations).innerJoin(runs, eq(runs.id, invitations.runId))
    .where(eq(runs.status, "RUNNING")).orderBy(desc(runs.createdAt));
  if (active.length === 0) return { count: 0, pollError: null }; // nothing is waiting on a reply: do not touch Gmail at all

  const threadIds = new Set(active.map((a) => a.threadId).filter((t): t is string => !!t));
  const stored = await d.db.select({ id: messages.providerMessageId }).from(messages)
    .where(and(eq(messages.direction, "IN"), inArray(messages.runId, [...new Set(active.map((a) => a.runId))])));
  let inbound;
  try {
    inbound = await d.mail.poll({ threadIds, knownIds: new Set(stored.map((s) => s.id)) });
  } catch (e) {
    // Gmail is rate limited or down. Replies wait for the next tick; reminders, closes and the summary must still run.
    return { count: 0, pollError: e instanceof Error ? e.message : String(e) };
  }
  let n = 0;
  for (const mail of inbound) {
    const hit = matchInvitation(mail, active);
    if (!hit) continue;
    const res = await d.db.insert(messages).values({
      runId: hit.runId, invitationId: hit.id, direction: "IN", providerMessageId: mail.messageId,
      subject: mail.subject, body: mail.body, createdAt: now,
    }).onConflictDoNothing().returning({ id: messages.id }); // duplicate delivery: no row, nothing to do
    if (res.length) n++;
  }
  return { count: n, pollError: null };
}

async function processMessages(d: TickDeps, now: Date): Promise<{ processed: number; deferred: number }> {
  const pending = await d.db.select({ m: messages }).from(messages)
    .innerJoin(runs, eq(runs.id, messages.runId))
    .where(and(eq(messages.direction, "IN"), isNull(messages.processedAt), eq(runs.status, "RUNNING")))
    .orderBy(asc(messages.id));
  const groups = new Map<string, (typeof messages.$inferSelect)[]>();
  for (const { m } of pending) groups.set(`${m.runId}|${m.invitationId}`, [...(groups.get(`${m.runId}|${m.invitationId}`) ?? []), m]);

  let processed = 0, deferred = 0;
  const started = Date.now();
  for (const list of groups.values()) {
    for (const msg of list) {
      // The function has a hard time limit. Leave the rest unprocessed; the next tick (a minute later) picks it up.
      if (Date.now() - started > MESSAGE_BUDGET_MS) return { processed, deferred };
      if (msg.nextAttemptAt && msg.nextAttemptAt > now) break; // still backing off; keep order
      const [row] = await d.db.select().from(invitations).where(and(eq(invitations.runId, msg.runId), eq(invitations.id, msg.invitationId)));
      if (!row) break;
      // Classify outside the transaction: a slow or failing LLM call must not hold row locks.
      const before = await d.db.transaction(async (tx) => loadThread(tx, row.runId, row.id));
      let raw;
      try {
        raw = await d.classify({
          ourLastMessage: before.lastOutbound, offeredFee: row.offeredFee,
          standardFee: row.standardFee, maxFee: row.maxFee, replyText: msg.body,
        });
      } catch (e) {
        // Do not guess. Leave the message unprocessed and retry on a later tick, with backoff.
        const attempts = msg.attempts + 1;
        await d.db.update(messages).set({ attempts, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) }).where(eq(messages.id, msg.id));
        await d.db.insert(events).values({
          runId: msg.runId, invitationId: msg.invitationId, type: "classifier_unavailable", createdAt: now,
          detail: { messageId: msg.providerMessageId, attempts, message: e instanceof Error ? e.message : String(e) },
        });
        deferred++;
        break;
      }
      const done = await d.db.transaction(async (tx) => {
        const locked = await lockInvitation(tx, msg.runId, msg.invitationId);
        if (!locked) return false; // another tick owns it
        const [fresh] = await tx.select().from(messages).where(eq(messages.id, msg.id)).for("update");
        if (!fresh || fresh.processedAt) return true; // already handled
        const c = await ctxOf(tx, locked);
        const result = verifyClassification(raw, msg.body);
        const w = txDeps(tx, msg.runId, d.mail, now);
        const stateBefore = c.core.state;
        const { next, actions } = transition(c.core, { type: "REPLY", result });
        c.core = next;
        if (next.state !== stateBefore) w.deps.log(c.info.id, "state_changed", { from: stateBefore, to: next.state, trigger: "REPLY" });
        w.deps.log(c.info.id, "reply_classified", { messageId: msg.providerMessageId, text: msg.body, classifier: raw, verified: result });
        await executeActions(c, w.deps, actions, msg.body);
        await save(tx, msg.runId, c, now, w.sentAny());
        await tx.update(messages).set({ processedAt: now, classifierJson: { raw, verified: result } }).where(eq(messages.id, msg.id));
        await w.flush();
        return true;
      });
      if (!done) break;
      processed++;
    }
  }
  return { processed, deferred };
}

async function runTimers(d: TickDeps, now: Date): Promise<number> {
  const live = await d.db.select().from(runs).where(eq(runs.status, "RUNNING"));
  let fired = 0;
  for (const run of live) {
    const elapsed = minutes(now, run.createdAt);
    const open = await d.db.select({ id: invitations.id }).from(invitations)
      .where(and(eq(invitations.runId, run.id), eq(invitations.inviteSent, true), inArray(invitations.state, ["PENDING", "CLARIFYING"])))
      .orderBy(asc(invitations.position));
    for (const { id } of open) {
      await d.db.transaction(async (tx) => {
        const row = await lockInvitation(tx, run.id, id);
        if (!row) return;
        const c = await ctxOf(tx, row);
        const due = dueTimerEvent(c.core, elapsed, d.timing);
        if (!due) return;
        // A reply we could not classify yet may still change the outcome: wait for it, until the hard deadline.
        const [unread] = await tx.select({ id: messages.id }).from(messages)
          .where(and(eq(messages.runId, run.id), eq(messages.invitationId, id), eq(messages.direction, "IN"), isNull(messages.processedAt))).limit(1);
        if (unread && elapsed < d.timing.hardDeadlineMin) return;
        const w = txDeps(tx, run.id, d.mail, now);
        const before = c.core.state;
        const { next, actions } = transition(c.core, due);
        c.core = next;
        if (next.state !== before) w.deps.log(id, "state_changed", { from: before, to: next.state, trigger: due.type });
        else w.deps.log(id, "timer_fired", { event: due.type });
        await executeActions(c, w.deps, actions, "");
        await save(tx, run.id, c, now, w.sentAny());
        await w.flush();
        fired++;
      });
    }
  }
  return fired;
}

async function sendSummaries(d: TickDeps, now: Date): Promise<number> {
  const live = await d.db.select({ id: runs.id }).from(runs).where(eq(runs.status, "RUNNING"));
  let sent = 0;
  for (const { id: runId } of live) {
    await d.db.transaction(async (tx) => {
      // Claim: lock the run row, and only proceed while summary_sent_at IS NULL.
      const [run] = await tx.select().from(runs)
        .where(and(eq(runs.id, runId), isNull(runs.summarySentAt))).for("update", { skipLocked: true });
      if (!run) return;
      const rows = await tx.select().from(invitations).where(eq(invitations.runId, runId)).orderBy(asc(invitations.position));
      if (rows.length === 0 || rows.some((r) => !isTerminal(r.state as State))) return;
      const [unread] = await tx.select({ id: messages.id }).from(messages)
        .where(and(eq(messages.runId, runId), eq(messages.direction, "IN"), isNull(messages.processedAt))).limit(1);
      if (unread && now < run.deadlineAt) return;
      const summary = buildSummary(rows.map((r) => ({ id: r.id, state: r.state as TerminalState, agreedFee: r.agreedFee })));
      const w = txDeps(tx, runId, d.mail, now);
      // A failed send leaves summary_sent_at NULL, so the next tick retries; a successful one is recorded in the same transaction.
      if (!(await guardedSend(w.deps, null, "summary", rows[0].managerEmail, summary))) {
        await w.flush();
        return;
      }
      const upd = await tx.update(runs).set({ summarySentAt: now, status: "COMPLETE" })
        .where(and(eq(runs.id, runId), isNull(runs.summarySentAt))).returning({ id: runs.id });
      if (upd.length) {
        await tx.insert(events).values({ runId, invitationId: null, type: "summary_sent", detail: { body: summary.body }, createdAt: now });
        sent++;
      }
      await w.flush();
    });
  }
  return sent;
}

/** One pass. Order matters: invites, ingest, replies, timers, then the summary. */
export async function tick(d: TickDeps): Promise<TickReport> {
  const now = (d.now ?? (() => new Date()))();
  const invitesSent = await sendPendingInvites(d, now);
  const { count: ingested, pollError } = await ingest(d, now);
  const { processed, deferred } = await processMessages(d, now);
  const timerEvents = await runTimers(d, now);
  const summariesSent = await sendSummaries(d, now);
  return { invitesSent, ingested, processed, deferred, timerEvents, summariesSent, pollError };
}
