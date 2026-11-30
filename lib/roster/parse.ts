import * as XLSX from "xlsx";

export interface RawSheet {
  headers: string[];
  rows: Record<string, unknown>[];
}

/** Sheets keyed by normalised name (lower case, trimmed). Keeps the original name for messages. */
export interface RawRoster {
  sheets: Map<string, RawSheet>;
}

export type ParseResult =
  | { ok: true; roster: RawRoster }
  | { ok: false; message: string };

const norm = (s: string) => s.trim().toLowerCase();

export function sheetFromObjects(rows: Record<string, unknown>[]): RawSheet {
  const headers: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!headers.includes(k)) headers.push(k);
  return { headers, rows };
}

/** Build a RawRoster from JSON arrays (used by the test-mode API). */
export function rosterFromJson(input: { creators?: Record<string, unknown>[]; invitations?: Record<string, unknown>[] }): RawRoster {
  const sheets = new Map<string, RawSheet>();
  if (input.creators) sheets.set("creators", sheetFromObjects(input.creators));
  if (input.invitations) sheets.set("invitations", sheetFromObjects(input.invitations));
  return { sheets };
}

/** Parse an .xlsx buffer into raw sheets. Never throws. */
export function parseWorkbook(data: Uint8Array | ArrayBuffer): ParseResult {
  try {
    const wb = XLSX.read(data, { type: "array", cellDates: true });
    const sheets = new Map<string, RawSheet>();
    for (const name of wb.SheetNames) {
      const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: "", blankrows: false, raw: true });
      if (grid.length === 0) {
        sheets.set(norm(name), { headers: [], rows: [] });
        continue;
      }
      const headers = grid[0].map((h) => String(h ?? "").trim());
      const rows = grid.slice(1).map((cells) => {
        const row: Record<string, unknown> = {};
        headers.forEach((h, i) => {
          if (h) row[h] = cells[i] ?? "";
        });
        return row;
      });
      sheets.set(norm(name), { headers: headers.filter(Boolean), rows });
    }
    return { ok: true, roster: { sheets } };
  } catch (e) {
    return { ok: false, message: `The file could not be read as an Excel workbook (${e instanceof Error ? e.message : "unknown error"}).` };
  }
}
