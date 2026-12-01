"use client";

import { useCallback, useEffect, useState, type DragEvent, type FormEvent } from "react";
import { fromDbResponse, GROUP_LABEL, type Group, type RunView } from "../lib/dashboard";
import { CreatorRow } from "./CreatorRow";

type RecentRun = { id: string; status: string; createdAt: string; total: number; sourceFileName: string | null };
type ApiError = { code?: string; row?: number | null; message: string };

const GROUPS: Group[] = ["CONFIRMED", "TALKING", "ESCALATED", "DECLINED", "NO_RESPONSE"];

export function Dashboard() {
  const [recent, setRecent] = useState<RecentRun[]>([]);
  const [runId, setRunId] = useState("");
  const [view, setView] = useState<RunView | null>(null);
  const [errors, setErrors] = useState<ApiError[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [link, setLink] = useState("");
  const [filter, setFilter] = useState<Group | "ALL">("ALL");
  const [updated, setUpdated] = useState("");

  const loadRecent = useCallback(async () => {
    try {
      const json = await (await fetch("/api/runs")).json();
      if (json.ok) setRecent(json.runs);
      return json.ok ? (json.runs as RecentRun[]) : [];
    } catch { return []; }
  }, []);

  // Reopen the run in the address (?run=), else the last one viewed, else the newest.
  useEffect(() => {
    (async () => {
      const list = await loadRecent();
      let wanted = new URLSearchParams(window.location.search).get("run") ?? "";
      if (!wanted) { try { wanted = localStorage.getItem("glowleaf:lastRun") ?? ""; } catch { /* storage unavailable */ } }
      setRunId(wanted || list[0]?.id || "");
    })();
  }, [loadRecent]);

  useEffect(() => {
    if (!runId) return;
    try { localStorage.setItem("glowleaf:lastRun", runId); } catch { /* storage unavailable */ }
    const url = new URL(window.location.href);
    url.searchParams.set("run", runId);
    window.history.replaceState(null, "", url);
  }, [runId]);

  // Keep the open campaign fresh while it is still running.
  useEffect(() => {
    if (!runId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      let status = "ERROR";
      try {
        const json = await (await fetch(`/api/runs/${encodeURIComponent(runId)}`)).json();
        if (json.ok) { setView(fromDbResponse(json)); setUpdated(new Date().toLocaleTimeString()); status = json.run.status; }
      } catch { /* try again on the next round */ }
      if (!stop && status === "RUNNING") timer = setTimeout(loop, 8000);
    };
    loop();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [runId]);

  async function send(label: string, init: RequestInit) {
    const res = await fetch("/api/upload", { method: "POST", ...init });
    const json = await res.json();
    if (json.ok) return { runId: json.runId as string, errors: [] as ApiError[] };
    const errs: ApiError[] = (json.errors ?? [{ message: "Upload failed." }]).map((e: ApiError) => ({ ...e, message: `${label}: ${e.message}` }));
    return { runId: "", errors: errs };
  }

  async function start(task: () => Promise<{ runId: string; errors: ApiError[] }[]>) {
    setBusy(true); setErrors([]);
    try {
      const results = await task();
      const ok = results.filter((r) => r.runId);
      setErrors(results.flatMap((r) => r.errors));
      if (ok.length) { setRunId(ok[ok.length - 1].runId); setFilter("ALL"); await loadRecent(); }
    } catch (e) {
      setErrors([{ message: e instanceof Error ? e.message : "Something went wrong." }]);
    } finally { setBusy(false); }
  }

  const uploadFiles = (files: FileList | File[]) =>
    start(async () => {
      const out = [];
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.set("file", file);
        out.push(await send(file.name, { body: form }));
      }
      return out;
    });

  const submitLink = (e: FormEvent) => {
    e.preventDefault();
    if (!link.trim()) return;
    start(async () => [await send("Link", { headers: { "content-type": "application/json" }, body: JSON.stringify({ link: link.trim() }) })]).then(() => setLink(""));
  };

  const onDrop = (e: DragEvent) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files); };

  const counts = (g: Group) => view?.creators.filter((c) => c.group === g).length ?? 0;
  const shown = view?.creators.filter((c) => filter === "ALL" || c.group === filter) ?? [];

  return (
    <>
      <div className="aurora" aria-hidden="true"><i /><i /><i /></div>
      <main>
        <header className="top">
          <h1>Glowleaf <span className="shine">outreach</span></h1>
          <p>Upload your creator list. We email everyone, handle the replies, and show where each person stands.</p>
        </header>

        <section className="panel start" aria-label="Start a campaign">
          <label className={`drop ${dragging ? "over" : ""}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
            <input type="file" multiple accept=".csv,.xlsx,.xls" disabled={busy} onChange={(e) => { if (e.target.files?.length) uploadFiles(e.target.files); e.target.value = ""; }} />
            <span className="drop-title">{busy ? "Working on it…" : "Drop your files here, or click to choose"}</span>
            <span className="drop-sub">CSV, XLSX or XLS · you can pick more than one</span>
          </label>
          <form className="linkrow" onSubmit={submitLink}>
            <input type="url" aria-label="Sheet link" placeholder="Or paste a Google Sheets or Drive link" value={link} onChange={(e) => setLink(e.target.value)} disabled={busy} />
            <button className="primary" disabled={busy || !link.trim()}>Start</button>
          </form>
          <p className="hint">Links must be shared as “Anyone with the link can view”. <a href="/sample_roster.csv" download>Sample CSV</a></p>
          {errors.length > 0 && (
            <div role="alert" className="errors">
              <strong>Nothing was sent for these. Fix them and try again:</strong>
              <ul>{errors.map((e, i) => <li key={i}>{e.row ? `Row ${e.row}: ` : ""}{e.message}</li>)}</ul>
            </div>
          )}
        </section>

        {recent.length > 1 && (
          <nav className="recent" aria-label="Campaigns">
            {recent.map((r) => (
              <button key={r.id} className={r.id === runId ? "on" : ""} onClick={() => { setRunId(r.id); setView(null); setFilter("ALL"); }}>
                {r.sourceFileName ?? "Campaign"} · {r.total} · {new Date(r.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
              </button>
            ))}
          </nav>
        )}

        {view ? (
          <section aria-label={view.title} className="board">
            <div className="board-head">
              <h2>{view.title}</h2>
              <span className={`status ${view.status === "RUNNING" ? "live" : ""}`}>{view.status === "RUNNING" ? "Running" : "Finished"}</span>
              {updated && <small>updated {updated}</small>}
            </div>

            <div className="filters" role="group" aria-label="Filter creators">
              <button className={filter === "ALL" ? "on" : ""} onClick={() => setFilter("ALL")}><b>{view.creators.length}</b> All</button>
              {GROUPS.map((g) => (
                <button key={g} data-group={g} className={filter === g ? "on" : ""} onClick={() => setFilter(filter === g ? "ALL" : g)}>
                  <b>{counts(g)}</b> {GROUP_LABEL[g]}
                </button>
              ))}
            </div>

            {view.summary && (
              <details className="summary-pill">
                <summary>Summary email sent to the manager</summary>
                <pre>{view.summary.body}</pre>
              </details>
            )}

            <ul className="creators">{shown.map((c, i) => <CreatorRow key={c.id} c={c} i={i} />)}</ul>
            {shown.length === 0 && <p className="empty">Nobody here yet.</p>}
          </section>
        ) : (
          !runId && <p className="empty">No campaigns yet. Upload a file or paste a link above to start.</p>
        )}
      </main>
    </>
  );
}
