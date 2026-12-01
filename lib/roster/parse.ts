import * as XLSX from "xlsx";
import { CREATOR_COLS, INVITE_COLS, mapColumns } from "./validate";

export interface RawSheet {
  headers: string[];
  rows: Record<string, unknown>[];
  /** Spreadsheet/CSV line number of each row, when it differs from index + 2 (used for error messages). */
  rowNumbers?: number[];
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

const cell = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").trim());

/**
 * CSV has one table, so it carries one invitation per row with the creator's details alongside:
 *   invite_id, creator_id, name, email, niche, standard_fee, max_fee, campaign, deliverables, post_deadline, manager_email
 * It is split into the Creators and Invitations sheets the validator expects. A creator repeated on several rows is
 * collapsed only when every creator field matches; a conflicting repeat is kept so validation reports it.
 * Never throws.
 */
export function parseCsv(text: string): ParseResult {
  try {
    const wb = XLSX.read(text.replace(/^﻿/, ""), { type: "string", raw: true }); // strip a UTF-8 BOM
    const first = wb.Sheets[wb.SheetNames[0]];
    const grid = first ? XLSX.utils.sheet_to_json<unknown[]>(first, { header: 1, defval: "", blankrows: false, raw: true }) : [];
    const sheets = new Map<string, RawSheet>();
    if (grid.length === 0) {
      sheets.set("creators", { headers: [], rows: [] });
      sheets.set("invitations", { headers: [], rows: [] });
      return { ok: true, roster: { sheets } };
    }
    const headers = grid[0].map((h) => cell(h));
    const rows: Record<string, unknown>[] = [];
    const lineNos: number[] = [];
    grid.slice(1).forEach((cells, i) => {
      const row: Record<string, unknown> = {};
      headers.forEach((h, j) => { if (h) row[h] = cells[j] ?? ""; });
      rows.push(row);
      lineNos.push(i + 2);
    });

    const cc = mapColumns(headers, CREATOR_COLS);
    const creatorHeaders = headers.filter((h) => Object.values(cc).includes(h));
    const seen = new Map<string, string>(); // creator id -> signature of its creator fields
    const creatorRows: Record<string, unknown>[] = [];
    const creatorLines: number[] = [];
    rows.forEach((row, i) => {
      const id = cc.id ? cell(row[cc.id]).toUpperCase() : "";
      const signature = creatorHeaders.map((h) => cell(row[h]).toLowerCase()).join("|");
      if (id && seen.get(id) === signature) return; // identical repeat: same creator on another invitation
      if (id && !seen.has(id)) seen.set(id, signature);
      creatorRows.push(row);
      creatorLines.push(lineNos[i]);
    });
    sheets.set("creators", { headers: creatorHeaders, rows: creatorRows, rowNumbers: creatorLines });
    const ic = mapColumns(headers, INVITE_COLS);
    const inviteHeaders = headers.filter((h) => Object.values(ic).includes(h));
    sheets.set("invitations", { headers: inviteHeaders, rows, rowNumbers: lineNos });
    return { ok: true, roster: { sheets } };
  } catch (e) {
    return { ok: false, message: `The file could not be read as CSV (${e instanceof Error ? e.message : "unknown error"}).` };
  }
}

/** Pick the parser from the file name or type. */
export async function parseUpload(file: { name: string; type?: string; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }): Promise<ParseResult> {
  const isCsv = /\.csv$/i.test(file.name) || /csv/i.test(file.type ?? "");
  return isCsv ? parseCsv(await file.text()) : parseWorkbook(new Uint8Array(await file.arrayBuffer()));
}

/** Raw bytes (e.g. fetched from a link): an Excel workbook (xlsx starts "PK", old xls starts D0 CF) or CSV text. */
export function parseRosterBytes(bytes: Uint8Array, name = ""): ParseResult {
  const isXlsx = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const isXls = bytes[0] === 0xd0 && bytes[1] === 0xcf;
  if (isXlsx || isXls) return parseWorkbook(bytes);
  void name;
  return parseCsv(new TextDecoder().decode(bytes));
}
