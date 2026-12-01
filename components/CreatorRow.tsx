"use client";

import type { CSSProperties } from "react";
import type { CreatorView } from "../lib/dashboard";

const OUTCOME: Record<string, string> = {
  CONFIRMED: "Confirmed", DECLINED: "Declined", ESCALATED: "Needs you", NO_RESPONSE: "No response",
};

/** One creator: who they are, where they are in the pipeline, and why, in one line. */
export function CreatorRow({ c, i }: { c: CreatorView; i: number }) {
  const labels = ["Contacted", "Replied", "Negotiating", OUTCOME[c.state] ?? "Decision"];
  const firstOpen = c.steps.findIndex((s) => !s);
  return (
    <li className="creator" data-group={c.group} style={{ "--i": i } as CSSProperties}>
      <div className="who">
        <span className="avatar" aria-hidden="true">{(c.name || "?").trim().charAt(0).toUpperCase()}</span>
        <div>
          <b>{c.name}</b>
          <small title={c.email}>{c.email} · {c.id}</small>
        </div>
      </div>

      <ol className="track" aria-label={`Pipeline for ${c.name}`}>
        {labels.map((label, n) => (
          <li key={label} className={`${c.steps[n] ? "done" : ""} ${n === firstOpen && c.group === "TALKING" ? "now" : ""}`}>
            <span className="pip" />
            <span className="lbl">{label}</span>
          </li>
        ))}
      </ol>

      <div className="out">
        {c.fee !== null && <span className="fee">₹{c.fee.toLocaleString("en-IN")}</span>}
      </div>

      <p className="reason">{c.reason}</p>

      {c.emails.length > 0 && (
        <details className="thread">
          <summary>Emails · {c.emails.length}</summary>
          {c.emails.map((m, n) => (
            <div key={n} className={`mail ${m.direction === "IN" ? "in" : ""}`}>
              <div className="subj">{m.direction === "IN" ? `${c.name} wrote` : "We sent"} · {m.subject}</div>
              <pre>{m.body}</pre>
            </div>
          ))}
        </details>
      )}
    </li>
  );
}
