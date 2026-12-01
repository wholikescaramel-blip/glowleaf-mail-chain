// Fetch a roster from a link. Works for Google Sheets and Drive files shared as "Anyone with the link can view",
// and for a direct .csv/.xlsx on a few trusted hosts. The host list is deliberately short: the server makes the request,
// so we never fetch arbitrary URLs (no localhost, no internal addresses).
export type LinkResult = { ok: true; bytes: Uint8Array; name: string } | { ok: false; message: string };

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_HOSTS = [
  /^docs\.google\.com$/, /^drive\.google\.com$/, /^drive\.usercontent\.google\.com$/,
  /(^|\.)googleusercontent\.com$/, /^raw\.githubusercontent\.com$/,
];
const allowed = (host: string) => ALLOWED_HOSTS.some((re) => re.test(host));

export function normalizeRosterLink(raw: string): { ok: true; url: string } | { ok: false; message: string } {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return { ok: false, message: "That doesn't look like a link." };
  }
  if (u.protocol !== "https:") return { ok: false, message: "Only https links are supported." };
  if (!allowed(u.hostname)) {
    return { ok: false, message: "Only Google Sheets, Google Drive and raw GitHub links are supported. Upload the file instead." };
  }
  const sheet = u.pathname.match(/^\/spreadsheets\/d\/([\w-]+)/);
  if (u.hostname === "docs.google.com" && sheet) {
    // export=xlsx keeps every tab, which the two-sheet roster needs
    return { ok: true, url: `https://docs.google.com/spreadsheets/d/${sheet[1]}/export?format=xlsx` };
  }
  const file = u.pathname.match(/^\/file\/d\/([\w-]+)/)?.[1] ?? (u.hostname === "drive.google.com" ? u.searchParams.get("id") : null);
  if (u.hostname === "drive.google.com" && file) {
    return { ok: true, url: `https://drive.google.com/uc?export=download&id=${file}` };
  }
  if (u.hostname === "docs.google.com") return { ok: false, message: "That Google link isn't a spreadsheet." };
  return { ok: true, url: u.toString() };
}

const looksLikeHtml = (b: Uint8Array) => /^\s*<(!doctype|html)/i.test(new TextDecoder().decode(b.slice(0, 200)));

export async function fetchRosterLink(raw: string, fetchImpl: typeof fetch = fetch): Promise<LinkResult> {
  const first = normalizeRosterLink(raw);
  if (!first.ok) return first;
  let url = first.url;
  try {
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "user-agent": "glowleaf-roster-fetch" } });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get("location");
        if (!next) break;
        const target = new URL(next, url);
        if (target.protocol !== "https:" || !allowed(target.hostname)) return { ok: false, message: "The link redirects somewhere that isn't supported." };
        url = target.toString();
        continue;
      }
      if (res.status === 403 || res.status === 401 || res.status === 404) {
        return { ok: false, message: "Couldn't open that link. Share it as 'Anyone with the link can view' and try again." };
      }
      if (!res.ok) return { ok: false, message: `The link returned an error (${res.status}).` };
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > MAX_BYTES) return { ok: false, message: "That file is over 5 MB." };
      if (/text\/html/i.test(res.headers.get("content-type") ?? "") || looksLikeHtml(bytes)) {
        return { ok: false, message: "That link isn't public (Google asked for a sign-in). Share it as 'Anyone with the link can view'." };
      }
      return { ok: true, bytes, name: decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "linked-roster") };
    }
    return { ok: false, message: "Too many redirects." };
  } catch (e) {
    return { ok: false, message: e instanceof Error && e.name === "TimeoutError" ? "The link took too long to respond." : "Couldn't reach that link." };
  }
}
