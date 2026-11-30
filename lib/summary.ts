import type { Rendered } from "./templates";
import type { TerminalState } from "./machine/types";

export const SUMMARY_SUBJECT = "Creator outreach summary";

export interface SummaryRow {
  id: string;
  state: TerminalState;
  agreedFee: number | null;
}

/** One line per invitation, in roster order. Only CONFIRMED rows carry a number; all others use "-". */
export function buildSummary(rows: SummaryRow[]): Rendered {
  const lines = rows.map((r) => {
    const fee = r.state === "CONFIRMED" && r.agreedFee !== null ? String(Math.trunc(r.agreedFee)) : "-";
    return `${r.id} | ${r.state} | ${fee}`;
  });
  return { subject: SUMMARY_SUBJECT, body: lines.join("\n") };
}
