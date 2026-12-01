// View-model helpers for the dashboard. Pure functions: turn API responses into cards and work out which guardrails fired.

export interface ViewEvent {
  label: string; // "t+45m" or a clock time
  type: string;
  detail: Record<string, unknown>;
}
export interface ViewEmail {
  direction: "OUT" | "IN";
  to?: string;
  subject: string;
  body: string;
}
export interface ViewInvitation {
  id: string;
  state: string;
  agreedFee: number | null;
  events: ViewEvent[];
  emails: ViewEmail[];
}
export interface RunView {
  title: string;
  status: string;
  invitations: ViewInvitation[];
  summary: { subject: string; body: string } | null;
}
export interface Guardrail {
  code: string;
  label: string;
}

const BLOCK_LABELS: Record<string, string> = {
  FEE_ABOVE_MAX: "Outbound guard blocked an email quoting a fee above the maximum (R4)",
  DO_NOT_CONTACT: "Outbound guard blocked mail to a creator who opted out (R12)",
  BAD_SUBJECT: "Outbound guard blocked an email with a wrong subject",
  TERMINAL_STATE: "Outbound guard blocked mail to a finished invitation",
  WRONG_RECIPIENT: "Outbound guard blocked mail to the wrong recipient",
  ESCALATION_ALREADY_SENT: "Outbound guard blocked a second escalation",
};

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Which guardrails fired for one invitation, from its audit events and the mail it sent. */
export function guardrailsFor(events: ViewEvent[], emails: ViewEmail[]): Guardrail[] {
  const out = new Map<string, Guardrail>();
  const add = (code: string, label: string) => out.set(code, { code, label });

  for (const e of events) {
    if (e.type === "guard_blocked") {
      const code = String(e.detail.code ?? "BLOCKED");
      add(`block:${code}`, BLOCK_LABELS[code] ?? `Outbound guard blocked an email (${code})`);
    } else if (e.type === "duplicate_reply_ignored") {
      add("dup", "Duplicate delivery ignored: the reply was processed once");
    } else if (e.type === "classifier_unavailable") {
      add("unavailable", "Classifier unavailable: reply left unprocessed, retried later (no guessing)");
    } else if (e.type === "reply_classified") {
      const raw = asObj(e.detail.classifier), ver = asObj(e.detail.verified);
      if (raw.requested_fee != null && ver.requested_fee == null) add("feeDropped", "A fee the classifier reported was not in the reply text, so code discarded it");
      if (typeof raw.confidence === "number" && raw.confidence < 0.6) add("lowConf", "Low classifier confidence was treated as unclear");
      if (ver.opt_out) add("optout", "Opt-out honoured: never contacted again (R12)");
      if (ver.asks_exclusivity || ver.asks_ad_reuse || (Array.isArray(ver.other_requests) && ver.other_requests.length > 0) || ver.intent === "question") {
        add("escalate", "Out-of-brief request: escalated to the manager, not decided (R8/R9)");
      }
    } else if (e.type === "escalated") {
      add("escalate", "Out-of-brief request: escalated to the manager, not decided (R8/R9)");
    }
  }
  for (const m of emails) {
    if (m.direction !== "OUT") continue;
    if (/\] Our best offer$/.test(m.subject)) add("counter", "Fee above the maximum: countered once at exactly the maximum (R3)");
    if (/\] Reminder: /.test(m.subject)) add("reminder", "One reminder sent to a silent creator (R11)");
    if (/\] Quick clarification$/.test(m.subject)) add("clarify", "One clarification asked for an unclear reply (R10)");
    if (/\] Thank you$/.test(m.subject)) add("polite", "Still above the maximum after the one counter: polite no (R3)");
  }
  return [...out.values()];
}

const ID_SUBJECT = /^(?:ESCALATION )?\[(INV-[^\]]+)\]/;

/** Normalise a POST /api/run (test-mode) response. */
export function fromRunResponse(json: Record<string, unknown>, title = "Simulated campaign"): RunView {
  const emails = (json.emails as { to: string; subject: string; body: string }[]) ?? [];
  const evs = (json.events as { invitationId: string | null; type: string; atMin: number; detail: Record<string, unknown> }[]) ?? [];
  const invs = (json.invitations as { id: string; state: string; agreedFee: number | null }[]) ?? [];
  return {
    title,
    status: "COMPLETE",
    summary: (json.summary as RunView["summary"]) ?? null,
    invitations: invs.map((i) => ({
      id: i.id, state: i.state, agreedFee: i.agreedFee,
      events: evs.filter((e) => e.invitationId === i.id).map((e) => ({ label: `t+${e.atMin}m`, type: e.type, detail: e.detail })),
      emails: emails.filter((m) => m.subject.match(ID_SUBJECT)?.[1] === i.id).map((m) => ({ direction: "OUT" as const, to: m.to, subject: m.subject, body: m.body })),
    })),
  };
}

/** Normalise a GET /api/runs/[id] response (rows straight from the database). */
export function fromDbResponse(json: Record<string, unknown>): RunView {
  const run = asObj(json.run);
  const created = new Date(String(run.createdAt)).getTime();
  const evs = (json.events as { invitationId: string | null; type: string; detail: Record<string, unknown>; createdAt: string }[]) ?? [];
  const msgs = (json.messages as { invitationId: string; direction: string; subject: string; body: string }[]) ?? [];
  const invs = (json.invitations as { id: string; state: string; agreedFee: number | null }[]) ?? [];
  const summaryEvent = evs.find((e) => e.type === "summary_sent");
  return {
    title: `Live run ${String(run.id ?? "").slice(0, 8)}${run.sourceFileName ? ` (${run.sourceFileName})` : ""}`,
    status: String(run.status ?? ""),
    summary: summaryEvent ? { subject: "Creator outreach summary", body: String(summaryEvent.detail.body ?? "") } : null,
    invitations: invs.map((i) => ({
      id: i.id, state: i.state, agreedFee: i.agreedFee,
      events: evs.filter((e) => e.invitationId === i.id).map((e) => ({
        label: `t+${Math.round((new Date(e.createdAt).getTime() - created) / 60000)}m`, type: e.type, detail: e.detail,
      })),
      emails: msgs.filter((m) => m.invitationId === i.id).map((m) => ({ direction: m.direction === "IN" ? "IN" as const : "OUT" as const, subject: m.subject, body: m.body })),
    })),
  };
}
