"use client";

import { useCallback, useEffect, useState } from "react";
import { fromDbResponse, fromRunResponse, type RunView } from "../lib/dashboard";
import { demoCreators, demoInvitations, demoReplies, TRICKY, type DemoReply } from "../lib/demo";
import { RunViewPanel } from "./RunViewPanel";

const RULES: [string, string][] = [
  ["R1", "Offer the standard fee"], ["R3", "Counter once at the max, then a polite no"], ["R4", "Never quote above the max"],
  ["R7", "A deal needs a clear yes to one fee"], ["R8", "Exclusivity? Escalate, never decide"], ["R10", "Unclear? Ask once"],
  ["R11", "One reminder, then stop"], ["R12", "Opt-out means never again"], ["✦", "Code decides, AI only reads"],
];

type RecentRun = { id: string; status: string; createdAt: string; total: number; confirmed: number; escalated: number };

type ApiError = { code: string; sheet?: string; row?: number | null; message: string };

function Errors({ errors }: { errors: ApiError[] }) {
  return (
    <div role="alert" className="errors">
      <strong>Nothing was sent. Fix these and try again:</strong>
      <ul>{errors.map((e, i) => <li key={i}><code>{e.code}</code>{e.row ? ` (row ${e.row})` : ""} {e.message}</li>)}</ul>
    </div>
  );
}

function TryIt() {
  const [replies, setReplies] = useState<DemoReply[]>(demoReplies);
  const [view, setView] = useState<RunView | null>(null);
  const [errors, setErrors] = useState<ApiError[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState("INV-010");
  const ids = demoInvitations.map((i) => i["Invite ID"]);

  const run = useCallback(async (list: DemoReply[]) => {
    setBusy(true); setErrors(null);
    try {
      const res = await fetch("/api/run", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ creators: demoCreators, invitations: demoInvitations, replies: list }),
      });
      const json = await res.json();
      if (json.ok) setView(fromRunResponse(json));
      else { setView(null); setErrors(json.errors ?? [{ code: "ERROR", message: "Request failed." }]); }
    } catch (e) {
      setErrors([{ code: "NETWORK", message: e instanceof Error ? e.message : "Request failed." }]);
    } finally { setBusy(false); }
  }, []);

  return (
    <div className="panel">
      <p>
        Runs a whole 15-creator campaign in one click against a fake mailbox, with virtual time, so the 45 / 90 / 105 minute timers
        fire instantly. Replies are labelled by the classifier, but every decision is made by code.
      </p>
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => run(replies)}>{busy ? "Running the campaign…" : "▶  Run simulated campaign"}</button>
        <button disabled={busy} onClick={() => { setReplies(demoReplies); setView(null); }}>Reset replies</button>
      </div>

      <fieldset>
        <legend>Make it hard: inject a tricky reply</legend>
        <label>Into invitation{" "}
          <select value={target} onChange={(e) => setTarget(e.target.value)}>{ids.map((i) => <option key={i}>{i}</option>)}</select>
        </label>
        <div className="chips">
          {TRICKY.map((t) => (
            <button key={t.label} onClick={() => setReplies((r) => [...r, { inviteId: target, text: t.text }])}>{t.label}</button>
          ))}
        </div>
      </fieldset>

      <details>
        <summary>Scripted replies ({replies.length})</summary>
        <ol className="replies">
          {replies.map((r, i) => (
            <li key={i}>
              <code>{r.inviteId}</code> <input aria-label={`Reply ${i + 1}`} value={r.text}
                onChange={(e) => setReplies((l) => l.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
              <button aria-label={`Remove reply ${i + 1}`} onClick={() => setReplies((l) => l.filter((_, j) => j !== i))}>×</button>
            </li>
          ))}
        </ol>
      </details>

      {errors && <Errors errors={errors} />}
      {view && <RunViewPanel view={view} />}
    </div>
  );
}

function Live() {
  const [runId, setRunId] = useState("");
  const [view, setView] = useState<RunView | null>(null);
  const [errors, setErrors] = useState<ApiError[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState<RecentRun[]>([]);

  const loadRecent = useCallback(async () => {
    try {
      const json = await (await fetch("/api/runs")).json();
      if (json.ok) setRecent(json.runs);
      return json.ok ? (json.runs as RecentRun[]) : [];
    } catch { return []; }
  }, []);

  // On first load: reopen the run in the address (?run=...), else the last one viewed, else the newest run.
  useEffect(() => {
    (async () => {
      const list = await loadRecent();
      let wanted = new URLSearchParams(window.location.search).get("run") ?? "";
      if (!wanted) { try { wanted = localStorage.getItem("glowleaf:lastRun") ?? ""; } catch { /* storage unavailable */ } }
      setRunId(wanted || list[0]?.id || "");
    })();
  }, [loadRecent]);

  // Remember the open run in the address and in this browser, so a refresh or a shared link reopens it.
  useEffect(() => {
    if (!runId) return;
    try { localStorage.setItem("glowleaf:lastRun", runId); } catch { /* storage unavailable */ }
    const url = new URL(window.location.href);
    url.searchParams.set("run", runId);
    window.history.replaceState(null, "", url);
  }, [runId]);

  const load = useCallback(async (id: string) => {
    const res = await fetch(`/api/runs/${encodeURIComponent(id)}`);
    const json = await res.json();
    if (json.ok) { setView(fromDbResponse(json)); setErrors(null); }
    else setErrors(json.errors);
    return json.ok ? (json.run.status as string) : "ERROR";
  }, []);

  useEffect(() => {
    if (!runId) return;
    let stop = false;
    const loop = async () => {
      const status = await load(runId).catch(() => "ERROR");
      if (!stop && status === "RUNNING") timer = setTimeout(loop, 10_000);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    loop();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [runId, load]);

  async function upload(file: File) {
    setBusy(true); setErrors(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: form });
      const json = await res.json();
      if (json.ok) { setRunId(json.runId); loadRecent(); }
      else setErrors(json.errors ?? [{ code: "ERROR", message: "Upload failed." }]);
    } catch (e) {
      setErrors([{ code: "NETWORK", message: e instanceof Error ? e.message : "Upload failed." }]);
    } finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <p>Upload the roster as Excel (sheets <em>Creators</em> and <em>Invitations</em>) or as one CSV with a row per invitation (<a href="/sample_roster.csv" download>sample CSV</a>). Every creator is emailed only after the whole file passes validation. Needs the database and Gmail to be configured.</p>
      <label className="file">
        Roster (.xlsx or .csv){" "}
        <input type="file" accept=".xlsx,.csv" disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      </label>
      {recent.length > 0 && (
        <fieldset>
          <legend>Recent runs (saved in the database)</legend>
          <div className="chips">
            {recent.map((r) => (
              <button key={r.id} aria-pressed={r.id === runId} className={r.id === runId ? "primary" : ""} onClick={() => setRunId(r.id)}>
                {new Date(r.createdAt).toLocaleString()} · {r.total} inv · {r.status}
                {r.confirmed ? ` · ${r.confirmed} confirmed` : ""}{r.escalated ? ` · ${r.escalated} escalated` : ""}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <div className="row">
        <input aria-label="Run ID" placeholder="Or open a run by ID" value={runId} onChange={(e) => setRunId(e.target.value.trim())} />
      </div>
      {errors && <Errors errors={errors} />}
      {view && <RunViewPanel view={view} />}
    </div>
  );
}

export function Dashboard() {
  const [tab, setTab] = useState<"try" | "live">("try");
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("run")) setTab("live");
  }, []);
  return (
    <>
      <div className="aurora" aria-hidden="true"><i /><i /><i /></div>
      <main>
        <section className="hero" aria-label="Glowleaf creator outreach">
          <span className="eyebrow"><span className="dot" /> Glowleaf creator outreach · live</span>
          <h1>Roster in. <span className="shine">Deals out.</span></h1>
          <p className="lede">Upload a creator list and every invitation ends up confirmed or clearly accounted for, with one summary at the end. Code makes every decision; the AI only reads and writes language.</p>
        </section>
        <div className="ticker" aria-label="The rules the system follows">
          <div className="ticker-track">
            {[...RULES, ...RULES].map(([tag, text], i) => (
              <span key={i} className="rule-pill" aria-hidden={i >= RULES.length}><b>{tag}</b>{text}</span>
            ))}
          </div>
        </div>
        <div role="tablist" className="tabs" data-tab={tab}>
          <button role="tab" aria-selected={tab === "try"} onClick={() => setTab("try")}>Try it</button>
          <button role="tab" aria-selected={tab === "live"} onClick={() => setTab("live")}>Live run</button>
        </div>
        {tab === "try" ? <TryIt /> : <Live />}
      </main>
    </>
  );
}
