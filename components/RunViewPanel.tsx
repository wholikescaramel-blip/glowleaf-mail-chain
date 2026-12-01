"use client";

import type { CSSProperties } from "react";
import { guardrailsFor, type RunView, type ViewInvitation } from "../lib/dashboard";

const BADGE: Record<string, string> = {
  CONFIRMED: "ok", DECLINED: "no", NO_RESPONSE: "muted", ESCALATED: "warn", PENDING: "info", CLARIFYING: "info",
};
const idx = (i: number) => ({ "--i": i }) as CSSProperties;

function Card({ inv, i }: { inv: ViewInvitation; i: number }) {
  const rails = guardrailsFor(inv.events, inv.emails);
  return (
    <article className="card" data-state={inv.state} style={idx(i)} aria-label={`Invitation ${inv.id}`}>
      <header>
        <h3>{inv.id}</h3>
        <span className={`badge ${BADGE[inv.state] ?? "info"}`}>{inv.state.replace("_", " ")}</span>
        {inv.state === "CONFIRMED" && inv.agreedFee !== null && <span className="fee">₹{inv.agreedFee.toLocaleString("en-IN")}</span>}
      </header>

      {rails.length > 0 && (
        <ul className="rails" aria-label="Guardrails that fired">
          {rails.map((g) => <li key={g.code}>{g.label}</li>)}
        </ul>
      )}

      <details>
        <summary>Timeline · {inv.events.length}</summary>
        <ol className="timeline">
          {inv.events.map((e, n) => (
            <li key={n}>
              <span className="t">{e.label}</span> <strong>{e.type.replace(/_/g, " ")}</strong>
              {e.type === "reply_classified" && <q>{String(e.detail.text ?? "")}</q>}
              {e.type === "state_changed" && <> {String(e.detail.from)} → {String(e.detail.to)}</>}
              {e.type === "guard_blocked" && <> {String(e.detail.message ?? "")}</>}
            </li>
          ))}
        </ol>
      </details>

      <details>
        <summary>Email thread · {inv.emails.length}</summary>
        {inv.emails.map((m, n) => (
          <div key={n} className={`mail ${m.direction === "IN" ? "in" : ""}`}>
            <div className="subj">{m.direction === "IN" ? "From creator: " : m.to ? `To ${m.to}: ` : ""}{m.subject}</div>
            <pre>{m.body}</pre>
          </div>
        ))}
      </details>
    </article>
  );
}

/** One summary line "INV-001 | CONFIRMED | 12000" as pieces for the receipt. */
function parseLine(line: string) {
  const [id, state, fee] = line.split(" | ").map((s) => s.trim());
  return { id, state, fee };
}

export function RunViewPanel({ view }: { view: RunView }) {
  const counts = view.invitations.reduce<Record<string, number>>((a, i) => ({ ...a, [i.state]: (a[i.state] ?? 0) + 1 }), {});
  const lines = view.summary ? view.summary.body.split("\n").filter(Boolean).map(parseLine) : [];
  return (
    <section aria-label={view.title}>
      <h2>{view.title} <span className="badge info">{view.status}</span></h2>
      <p className="counts">
        {Object.entries(counts).map(([k, v], n) => (
          <span key={k} className={`stat ${BADGE[k] ?? "info"}`} style={idx(n)}><b>{v}</b><span>{k.replace("_", " ")}</span></span>
        ))}
      </p>

      <div className="summary">
        <header>
          <h3>Summary email {view.summary ? "" : "· not sent yet"}</h3>
          {view.summary && <span className="subj">Subject: {view.summary.subject}</span>}
        </header>
        {view.summary && (
          <>
            <ul className="receipt" aria-label="Summary lines">
              {lines.map((l, n) => (
                <li key={l.id + n} style={idx(n)}>
                  <code>{l.id}</code>
                  <span><span className={`badge ${BADGE[l.state] ?? "info"}`}>{l.state?.replace("_", " ")}</span></span>
                  <span className={`amt ${l.fee === "-" ? "none" : ""}`}>{l.fee === "-" ? "-" : `₹${Number(l.fee).toLocaleString("en-IN")}`}</span>
                </li>
              ))}
            </ul>
            <details>
              <summary>Exactly as sent</summary>
              <pre data-testid="summary-body">{view.summary.body}</pre>
            </details>
          </>
        )}
      </div>

      <div className="grid">{view.invitations.map((inv, n) => <Card key={inv.id} inv={inv} i={n} />)}</div>
    </section>
  );
}
