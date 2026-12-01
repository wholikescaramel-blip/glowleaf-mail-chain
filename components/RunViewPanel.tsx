"use client";

import { guardrailsFor, type RunView, type ViewInvitation } from "../lib/dashboard";

const BADGE: Record<string, string> = {
  CONFIRMED: "ok", DECLINED: "no", NO_RESPONSE: "muted", ESCALATED: "warn", PENDING: "info", CLARIFYING: "info",
};

function Card({ inv }: { inv: ViewInvitation }) {
  const rails = guardrailsFor(inv.events, inv.emails);
  return (
    <article className="card" aria-label={`Invitation ${inv.id}`}>
      <header>
        <h3>{inv.id}</h3>
        <span className={`badge ${BADGE[inv.state] ?? "info"}`}>{inv.state}</span>
        {inv.state === "CONFIRMED" && inv.agreedFee !== null && <span className="fee">₹{inv.agreedFee.toLocaleString("en-IN")}</span>}
      </header>

      {rails.length > 0 && (
        <ul className="rails" aria-label="Guardrails that fired">
          {rails.map((g) => <li key={g.code}>{g.label}</li>)}
        </ul>
      )}

      <details>
        <summary>Timeline ({inv.events.length})</summary>
        <ol className="timeline">
          {inv.events.map((e, i) => (
            <li key={i}>
              <span className="t">{e.label}</span> <strong>{e.type.replace(/_/g, " ")}</strong>
              {e.type === "reply_classified" && <q>{String(e.detail.text ?? "")}</q>}
              {e.type === "state_changed" && <> {String(e.detail.from)} → {String(e.detail.to)}</>}
              {e.type === "guard_blocked" && <> {String(e.detail.message ?? "")}</>}
            </li>
          ))}
        </ol>
      </details>

      <details>
        <summary>Email thread ({inv.emails.length})</summary>
        {inv.emails.map((m, i) => (
          <div key={i} className={`mail ${m.direction === "IN" ? "in" : ""}`}>
            <div className="subj">{m.direction === "IN" ? "From creator: " : m.to ? `To ${m.to}: ` : ""}{m.subject}</div>
            <pre>{m.body}</pre>
          </div>
        ))}
      </details>
    </article>
  );
}

export function RunViewPanel({ view }: { view: RunView }) {
  const counts = view.invitations.reduce<Record<string, number>>((a, i) => ({ ...a, [i.state]: (a[i.state] ?? 0) + 1 }), {});
  return (
    <section aria-label={view.title}>
      <h2>{view.title} <span className="badge info">{view.status}</span></h2>
      <p className="counts">
        {Object.entries(counts).map(([k, v]) => <span key={k} className={`badge ${BADGE[k] ?? "info"}`}>{k} {v}</span>)}
      </p>

      <div className="summary">
        <h3>Summary email {view.summary ? "" : "(not sent yet)"}</h3>
        {view.summary && (
          <>
            <div className="subj">Subject: {view.summary.subject}</div>
            <pre data-testid="summary-body">{view.summary.body}</pre>
          </>
        )}
      </div>

      <div className="grid">{view.invitations.map((i) => <Card key={i.id} inv={i} />)}</div>
    </section>
  );
}
