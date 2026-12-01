// View model for the dashboard: one row per creator, with where they are in the pipeline and a plain one-line reason.
// Pure functions over the data /api/runs/{id} returns.

export interface EmailView {
  direction: "OUT" | "IN";
  subject: string;
  body: string;
}

export type Group = "TALKING" | "CONFIRMED" | "DECLINED" | "ESCALATED" | "NO_RESPONSE";

export interface CreatorView {
  id: string;
  name: string;
  email: string;
  state: string;
  group: Group;
  fee: number | null;
  /** The four pipeline steps: contacted, replied, negotiating, decided. */
  steps: [boolean, boolean, boolean, boolean];
  reason: string;
  emails: EmailView[];
}

export interface RunView {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  summary: { subject: string; body: string } | null;
  creators: CreatorView[];
}

export const GROUP_LABEL: Record<Group, string> = {
  TALKING: "In conversation", CONFIRMED: "Confirmed", DECLINED: "Declined", ESCALATED: "Needs you", NO_RESPONSE: "No response",
};

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

interface Row {
  id: string; creatorName: string; creatorEmail: string; state: string; agreedFee: number | null;
  standardFee: number; maxFee: number; offeredFee: number;
  counterUsed: boolean; clarifyUsed: boolean; reminderSent: boolean; doNotContact: boolean;
  hasReplied: boolean; inviteSent: boolean; escalationReason: string | null; creativeAsk?: boolean;
}
interface Ev { invitationId: string | null; type: string; detail: Record<string, unknown> }

export const groupOf = (state: string): Group =>
  state === "CONFIRMED" || state === "DECLINED" || state === "ESCALATED" || state === "NO_RESPONSE" ? state : "TALKING";

/** One short sentence saying why this creator is where they are. Plain words, no jargon. */
export function reasonFor(r: Row, events: Ev[]): string {
  const replies = events.filter((e) => e.type === "reply_classified").map((e) => obj(e.detail.verified));
  const last = replies[replies.length - 1] ?? {};
  switch (r.state) {
    case "CONFIRMED":
      if (r.counterUsed) return `Asked for more than our limit. We offered ${rupees(r.maxFee)} and they accepted.`;
      if (r.agreedFee === r.standardFee) return `Accepted the standard fee of ${rupees(r.standardFee)}.`;
      return `Asked for ${rupees(r.agreedFee ?? 0)}, within the approved maximum, and confirmed.`;
    case "DECLINED":
      if (r.doNotContact) return "Asked us to stop emailing, so we won't contact them again.";
      if (last.asks_exclusivity) return "Asked for exclusivity, which this brief rules out.";
      if (last.asks_ad_reuse) return "Asked to reuse the content in ads, which this brief rules out.";
      if (last.intent === "decline") return "Said they're not interested.";
      if (r.counterUsed) return `Still wanted more than our best offer of ${rupees(r.maxFee)}, so we politely said no.`;
      if (r.clarifyUsed) return "Replied unclearly twice, so we took it as a no.";
      return "Declined.";
    case "ESCALATED":
      return r.escalationReason
        ? `Needs your decision: ${r.escalationReason.replace(/^Creator /, "").replace(/; asks: /g, ", ").replace(/^asks: /, "asks ")}.`
        : "Needs your decision.";
    case "NO_RESPONSE":
      if (r.hasReplied) return "Replied, but never confirmed a fee.";
      return r.reminderSent ? "No reply, even after a reminder." : "No reply.";
    default:
      if (!r.inviteSent) return "Invitation not sent yet.";
      if (!r.hasReplied) return r.reminderSent ? "Reminder sent. Waiting for a reply." : "Invitation sent. Waiting for a reply.";
      if (r.state === "CLARIFYING") return "We asked them to clarify. Waiting for their answer.";
      const more = r.creativeAsk ? " They also want creative freedom, which we'll flag once the fee is settled." : "";
      if (r.counterUsed) return `We offered our best, ${rupees(r.maxFee)}. Waiting for a clear yes.${more}`;
      if (r.offeredFee !== r.standardFee) return `Asked for ${rupees(r.offeredFee)}. Waiting for their yes.${more}`;
      return `In conversation.${more}`;
  }
}

export function fromDbResponse(json: Record<string, unknown>): RunView {
  const run = obj(json.run);
  const evs = ((json.events as (Ev & { createdAt?: string })[]) ?? []);
  const msgs = (json.messages as { invitationId: string; direction: string; subject: string; body: string }[]) ?? [];
  const rows = (json.invitations as Row[]) ?? [];
  const summaryEvent = evs.find((e) => e.type === "summary_sent");
  return {
    id: String(run.id ?? ""),
    title: run.sourceFileName ? String(run.sourceFileName) : "Campaign",
    status: String(run.status ?? ""),
    createdAt: String(run.createdAt ?? ""),
    summary: summaryEvent ? { subject: "Creator outreach summary", body: String(summaryEvent.detail.body ?? "") } : null,
    creators: rows.map((r) => {
      const terminal = r.state === "CONFIRMED" || r.state === "DECLINED" || r.state === "ESCALATED" || r.state === "NO_RESPONSE";
      return {
        id: r.id, name: r.creatorName, email: r.creatorEmail, state: r.state, group: groupOf(r.state),
        fee: r.state === "CONFIRMED" ? r.agreedFee : null,
        steps: [r.inviteSent, r.hasReplied, r.counterUsed || r.clarifyUsed || r.offeredFee !== r.standardFee || r.state === "CONFIRMED", terminal],
        reason: reasonFor(r, evs.filter((e) => e.invitationId === r.id)),
        emails: msgs.filter((m) => m.invitationId === r.id).map((m) => ({ direction: m.direction === "IN" ? "IN" as const : "OUT" as const, subject: m.subject, body: m.body })),
      };
    }),
  };
}
