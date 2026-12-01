import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { fetchRosterLink, normalizeRosterLink } from "../lib/roster/link";
import { parseRosterBytes } from "../lib/roster/parse";
import { validateRoster } from "../lib/roster/validate";

const ok = (r: ReturnType<typeof normalizeRosterLink>) => (r.ok ? r.url : r.message);

describe("normalizeRosterLink", () => {
  it("turns a Google Sheets link into an xlsx export (keeps every tab)", () => {
    expect(ok(normalizeRosterLink("https://docs.google.com/spreadsheets/d/1TgcKh_YwBgT63EiLsumKqFBr6-fUpT2V/edit?gid=943643588#gid=943643588")))
      .toBe("https://docs.google.com/spreadsheets/d/1TgcKh_YwBgT63EiLsumKqFBr6-fUpT2V/export?format=xlsx");
  });
  it("turns Drive file links into direct downloads", () => {
    expect(ok(normalizeRosterLink("https://drive.google.com/file/d/ABC_123-x/view?usp=sharing"))).toBe("https://drive.google.com/uc?export=download&id=ABC_123-x");
    expect(ok(normalizeRosterLink("https://drive.google.com/open?id=ABC_123-x"))).toBe("https://drive.google.com/uc?export=download&id=ABC_123-x");
  });
  it("adds https when it is missing", () => {
    expect(normalizeRosterLink("docs.google.com/spreadsheets/d/abc/edit").ok).toBe(true);
  });
  it("refuses anything that is not a trusted https host: no localhost, no internal addresses, no http", () => {
    for (const bad of ["http://docs.google.com/spreadsheets/d/abc", "https://localhost/x.csv", "https://127.0.0.1/x.csv", "https://169.254.169.254/latest/meta-data", "https://evil.example.com/roster.csv", "not a link at all"]) {
      expect(normalizeRosterLink(bad).ok, bad).toBe(false);
    }
  });
});

const res = (body: BodyInit | null, init: ResponseInit = {}) => new Response(body, init);
const fakeFetch = (...responses: Response[]) => {
  const urls: string[] = [];
  const f = (async (u: RequestInfo | URL) => { urls.push(String(u)); return responses.shift()!; }) as typeof fetch;
  return { f, urls };
};

describe("fetchRosterLink", () => {
  it("fetches a public sheet and the bytes parse as a valid roster", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ creator_id: "C1", name: "A", email: "a@x.com", standard_fee: 10000, max_fee: 14000 }]), "Creators");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ invite_id: "INV-001", creator_id: "C1", manager_email: "m@x.com" }]), "Invitations");
    const xlsx = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    const { f, urls } = fakeFetch(res(xlsx, { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } }));
    const got = await fetchRosterLink("https://docs.google.com/spreadsheets/d/abc/edit", f);
    expect(got.ok).toBe(true);
    expect(urls[0]).toBe("https://docs.google.com/spreadsheets/d/abc/export?format=xlsx");
    if (!got.ok) return;
    const parsed = parseRosterBytes(got.bytes, got.name);
    expect(parsed.ok && validateRoster(parsed.roster).ok).toBe(true);
  });

  it("reads CSV text from a link", () => {
    const csv = "invite_id,creator_id,name,email,standard_fee,max_fee,manager_email\nINV-001,C1,A,a@x.com,10000,14000,m@x.com";
    const parsed = parseRosterBytes(new TextEncoder().encode(csv));
    expect(parsed.ok && validateRoster(parsed.roster).ok).toBe(true);
  });

  it("follows redirects only to trusted hosts", async () => {
    const good = fakeFetch(res(null, { status: 302, headers: { location: "https://drive.usercontent.google.com/download?id=abc" } }), res("a,b\n1,2", { headers: { "content-type": "text/csv" } }));
    expect((await fetchRosterLink("https://drive.google.com/file/d/abc/view", good.f)).ok).toBe(true);
    const bad = fakeFetch(res(null, { status: 302, headers: { location: "https://evil.example.com/x" } }));
    const r = await fetchRosterLink("https://drive.google.com/file/d/abc/view", bad.f);
    expect(!r.ok && r.message).toMatch(/redirects somewhere/);
  });

  it("explains a private sheet (Google returns a sign-in page) instead of failing mysteriously", async () => {
    const { f } = fakeFetch(res("<!DOCTYPE html><html>Sign in</html>", { headers: { "content-type": "text/html" } }));
    const r = await fetchRosterLink("https://docs.google.com/spreadsheets/d/abc/edit", f);
    expect(!r.ok && r.message).toMatch(/Anyone with the link/);
  });

  it("handles errors, a missing page and oversize files without throwing", async () => {
    expect((await fetchRosterLink("https://docs.google.com/spreadsheets/d/abc", fakeFetch(res("no", { status: 404 })).f)).ok).toBe(false);
    expect((await fetchRosterLink("https://docs.google.com/spreadsheets/d/abc", fakeFetch(res("boom", { status: 500 })).f)).ok).toBe(false);
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    const r = await fetchRosterLink("https://raw.githubusercontent.com/x/y/main/roster.csv", fakeFetch(res(big)).f);
    expect(!r.ok && r.message).toMatch(/over 5 MB/);
    const throwing = (async () => { throw new Error("network down"); }) as typeof fetch;
    expect((await fetchRosterLink("https://docs.google.com/spreadsheets/d/abc", throwing)).ok).toBe(false);
  });
});
