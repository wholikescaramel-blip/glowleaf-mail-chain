// Every email body lives here. Slots only: the fee in any creator email comes from code, never from an LLM.
import { formatFee } from "./fees";
import type { ValidationError } from "./roster/validate";
import type { CreatorTemplate } from "./machine/types";

export interface Rendered {
  subject: string;
  body: string;
}

export interface CreatorSlots {
  invId: string;
  creatorName: string;
  campaign: string;
  product: string;
  deliverables: string;
  postingDeadline: string;
}

const sign = "Warm regards,\nTeam Glowleaf";

/** Optional roster columns may be blank: leave the line out rather than print an empty slot. */
const line = (label: string, v: string) => (v.trim() ? [`${label}: ${v}`] : []);
const about = (s: CreatorSlots) =>
  [s.campaign && `our "${s.campaign}" campaign`, s.product && `for ${s.product}`].filter(Boolean).join(" ") || "our upcoming campaign";
const subj = (id: string, rest: string) => `[${id}] ${rest}`;

export function invite(s: CreatorSlots, fee: number): Rendered {
  return {
    subject: subj(s.invId, "Collaboration with Glowleaf"),
    body: [
      `Hi ${s.creatorName},`,
      "",
      `We'd love to work with you on ${about(s)}.`,
      "",
      ...line("Deliverables", s.deliverables),
      ...line("Posting deadline", s.postingDeadline),
      `Fee: ${formatFee(fee)}`,
      "",
      "If this works for you, just reply to this email and let us know.",
      "",
      sign,
    ].join("\n"),
  };
}

export function reminder(s: CreatorSlots, fee: number): Rendered {
  return {
    subject: subj(s.invId, "Reminder: collaboration with Glowleaf"),
    body: [
      `Hi ${s.creatorName},`,
      "",
      `A quick reminder about ${about(s)}. The fee on offer is ${formatFee(fee)}.`,
      "Could you let us know if you'd like to go ahead?",
      "",
      sign,
    ].join("\n"),
  };
}

export function clarify(s: CreatorSlots): Rendered {
  return {
    subject: subj(s.invId, "Quick clarification"),
    body: [
      `Hi ${s.creatorName},`,
      "",
      "Thanks for getting back to us. We want to be sure we understood you correctly.",
      "Could you tell us in a line whether you'd like to take part, and the fee you have in mind?",
      "",
      sign,
    ].join("\n"),
  };
}

export function counterAtMax(s: CreatorSlots, maxFee: number): Rendered {
  return {
    subject: subj(s.invId, "Our best offer"),
    body: [
      `Hi ${s.creatorName},`,
      "",
      `Thank you for sharing your rate. Unfortunately that is above what we can do for this collaboration. The most we can offer is ${formatFee(maxFee)}.`,
      "Is there any chance it could work for you within that range? If so, please reply with a clear yes.",
      "",
      sign,
    ].join("\n"),
  };
}

export function confirmFee(s: CreatorSlots, fee: number): Rendered {
  return {
    subject: subj(s.invId, "Please confirm the fee"),
    body: [
      `Hi ${s.creatorName},`,
      "",
      `We can do ${formatFee(fee)} for this collaboration. Please reply "yes" to confirm and we'll lock it in.`,
      "",
      sign,
    ].join("\n"),
  };
}

export function dealConfirmed(s: CreatorSlots, fee: number): Rendered {
  return {
    subject: subj(s.invId, "Confirmed: collaboration with Glowleaf"),
    body: [
      `Hi ${s.creatorName},`,
      "",
      `Wonderful, it's confirmed. Fee: ${formatFee(fee)} for ${about(s)}.`,
      ...line("Deliverables", s.deliverables),
      ...line("Posting deadline", s.postingDeadline),
      "",
      sign,
    ].join("\n"),
  };
}

export function politeNo(s: CreatorSlots): Rendered {
  return {
    subject: subj(s.invId, "Thank you"),
    body: [
      `Hi ${s.creatorName},`,
      "",
      "Thank you for your time and for talking numbers with us. Unfortunately we can't go further on this one.",
      "We'd be glad to work together another time.",
      "",
      sign,
    ].join("\n"),
  };
}

/** Neutral by design: says nothing that could read as agreement or refusal. */
export function holdingReply(s: CreatorSlots): Rendered {
  return {
    subject: subj(s.invId, "Re: your reply"),
    body: [
      `Hi ${s.creatorName},`,
      "",
      "Thanks, we're checking this with the team and will come back to you.",
      "",
      sign,
    ].join("\n"),
  };
}

export function renderCreatorTemplate(t: CreatorTemplate, s: CreatorSlots, fee: number | null): Rendered {
  const need = (): number => {
    if (fee === null) throw new Error(`Template ${t} needs a fee`);
    return fee;
  };
  switch (t) {
    case "reminder": return reminder(s, need());
    case "clarify": return clarify(s);
    case "counter_at_max": return counterAtMax(s, need());
    case "confirm_fee": return confirmFee(s, need());
    case "deal_confirmed": return dealConfirmed(s, need());
    case "polite_no": return politeNo(s);
    case "holding": return holdingReply(s);
  }
}

// ---- Manager emails ----

export interface ThreadLine {
  direction: "OUT" | "IN";
  text: string;
}

export interface EscalationSlots {
  invId: string;
  creatorName: string;
  creatorEmail: string;
  campaign: string;
  product: string;
  reason: string;
  creatorRequest: string;
  thread: ThreadLine[];
  feeOnTable: number;
  standardFee: number;
  maxFee: number;
}

export function escalation(s: EscalationSlots): Rendered {
  const thread = s.thread.map((l) => `  ${l.direction === "OUT" ? "Glowleaf" : s.creatorName}: ${l.text.replace(/\n+/g, " ").trim()}`);
  return {
    subject: `ESCALATION [${s.invId}]`,
    body: [
      `Invitation ${s.invId} needs your decision.`,
      "",
      `Creator: ${s.creatorName} <${s.creatorEmail}>`,
      `Campaign: ${s.campaign}`,
      `Product: ${s.product}`,
      `Why this was escalated: ${s.reason}`,
      "",
      "The creator's request, verbatim:",
      `  "${s.creatorRequest}"`,
      "",
      "Thread so far:",
      ...thread,
      "",
      `Fee currently on the table: ${formatFee(s.feeOnTable)} (standard ${formatFee(s.standardFee)}, approved maximum ${formatFee(s.maxFee)})`,
      "",
      "Suggested decision: review the request, then reply to the creator yourself; nothing has been agreed or refused on your behalf.",
    ].join("\n"),
  };
}

export function validationRejection(fileName: string | null, errors: ValidationError[]): Rendered {
  return {
    subject: "Creator outreach upload rejected",
    body: [
      `We could not start outreach${fileName ? ` for ${fileName}` : ""}. No creator has been emailed.`,
      "Please fix the following and upload again:",
      "",
      ...errors.map((e) => `- ${e.sheet}${e.row ? ` row ${e.row}` : ""}: ${e.message}`),
    ].join("\n"),
  };
}
