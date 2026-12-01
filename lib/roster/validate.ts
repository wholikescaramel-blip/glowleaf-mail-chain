import { parseFeeCell } from "../fees";
import type { RawRoster, RawSheet } from "./parse";

export type ErrorCode =
  | "BAD_REQUEST"
  | "UNREADABLE_FILE"
  | "MISSING_SHEET"
  | "MISSING_COLUMN"
  | "EMPTY_INVITATIONS"
  | "MISSING_FIELD"
  | "DUPLICATE_INVITE_ID"
  | "DUPLICATE_CREATOR_ID"
  | "UNKNOWN_CREATOR"
  | "MISSING_CREATOR_EMAIL"
  | "INVALID_CREATOR_EMAIL"
  | "MISSING_MANAGER_EMAIL"
  | "INVALID_MANAGER_EMAIL"
  | "INVALID_FEE"
  | "FEE_ORDER";

export interface ValidationError {
  code: ErrorCode;
  sheet: string;
  row: number | null;
  message: string;
}

export interface Creator {
  id: string;
  name: string;
  email: string;
  niche: string;
  standardFee: number;
  maxFee: number;
}

/** An invitation joined with its creator: everything the campaign needs. */
export interface RosterInvitation {
  id: string;
  creatorId: string;
  creatorName: string;
  creatorEmail: string;
  niche: string;
  campaign: string;
  product: string;
  deliverables: string;
  postingDeadline: string;
  managerEmail: string;
  standardFee: number;
  maxFee: number;
}

export type ValidationResult =
  | { ok: true; invitations: RosterInvitation[] }
  | { ok: false; errors: ValidationError[]; managerEmail: string | null };

export const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]+$/;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export const CREATOR_COLS = {
  id: ["id", "creatorid", "creatorcode"],
  name: ["name", "creatorname", "fullname"],
  email: ["email", "emailaddress", "creatoremail", "mail"],
  niche: ["niche", "category", "vertical"],
  standardFee: ["standardfee", "stdfee", "standardrate", "fee", "basefee"],
  maxFee: ["maxfee", "maximumfee", "maximumapprovedfee", "maxapprovedfee", "approvedmaxfee", "maxapproved", "maxapprovedrate"],
} as const;

export const INVITE_COLS = {
  id: ["inviteid", "invitationid", "invite", "invitation", "id", "invid"],
  creator: ["creator", "creatorid", "creatorcode"],
  campaign: ["campaign", "campaignname"],
  product: ["product", "productname"],
  deliverables: ["deliverables", "deliverable"],
  deadline: ["postingdeadline", "deadline", "postdeadline", "postby", "postingdate"],
  managerEmail: ["manageremail", "manager", "manageremailaddress", "brandmanageremail"],
} as const;

const SHEET_NAMES = {
  creators: ["creators", "creator"],
  invitations: ["invitations", "invitation", "invites", "invite"],
};

type ColumnMap<K extends string> = Partial<Record<K, string>>;

export function mapColumns<K extends string>(headers: string[], spec: Record<K, readonly string[]>): ColumnMap<K> {
  const out: ColumnMap<K> = {};
  for (const key of Object.keys(spec) as K[]) {
    const found = headers.find((h) => spec[key].includes(squash(h)));
    if (found !== undefined) out[key] = found;
  }
  return out;
}

function findSheet(roster: RawRoster, names: string[]): RawSheet | undefined {
  for (const [name, sheet] of roster.sheets) if (names.includes(squash(name))) return sheet;
  return undefined;
}

function cellText(v: unknown): string {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

const isBlankRow = (row: Record<string, unknown>) => Object.values(row).every((v) => cellText(v) === "");

/** Parse everything, collect every error, then decide. Never throws. */
export function validateRoster(roster: RawRoster): ValidationResult {
  const errors: ValidationError[] = [];
  const err = (code: ErrorCode, sheet: string, row: number | null, message: string) => errors.push({ code, sheet, row, message });

  const creatorsSheet = findSheet(roster, SHEET_NAMES.creators);
  const invitesSheet = findSheet(roster, SHEET_NAMES.invitations);
  if (!creatorsSheet) err("MISSING_SHEET", "Creators", null, 'Required sheet "Creators" is missing.');
  if (!invitesSheet) err("MISSING_SHEET", "Invitations", null, 'Required sheet "Invitations" is missing.');

  const cCols = creatorsSheet ? mapColumns(creatorsSheet.headers, CREATOR_COLS) : {};
  const iCols = invitesSheet ? mapColumns(invitesSheet.headers, INVITE_COLS) : {};

  const requireCols = <K extends string>(sheetName: string, cols: ColumnMap<K>, required: Record<K, string>) => {
    let ok = true;
    for (const key of Object.keys(required) as K[]) {
      if (!cols[key]) {
        ok = false;
        err("MISSING_COLUMN", sheetName, null, `Sheet "${sheetName}" has no "${required[key]}" column.`);
      }
    }
    return ok;
  };
  const creatorColsOk = creatorsSheet
    ? requireCols("Creators", cCols as ColumnMap<keyof typeof CREATOR_COLS>, {
        id: "ID", name: "Name", email: "Email", standardFee: "Standard fee", maxFee: "Maximum approved fee",
      } as Record<keyof typeof CREATOR_COLS, string>)
    : false;
  if (invitesSheet && invitesSheet.rows.every(isBlankRow)) {
    err("EMPTY_INVITATIONS", "Invitations", null, "The Invitations sheet has no invitations.");
  }
  const inviteColsOk = invitesSheet && !invitesSheet.rows.every(isBlankRow)
    ? requireCols("Invitations", iCols as ColumnMap<keyof typeof INVITE_COLS>, {
        id: "Invite ID", creator: "Creator", managerEmail: "Manager email",
      } as Record<keyof typeof INVITE_COLS, string>)
    : false;

  const get = (row: Record<string, unknown>, col: string | undefined) => (col ? cellText(row[col]) : "");

  // ---- Creators ----
  const creators = new Map<string, Creator>();
  if (creatorsSheet && creatorColsOk) {
    creatorsSheet.rows.forEach((row, i) => {
      if (isBlankRow(row)) return;
      const rowNo = creatorsSheet.rowNumbers?.[i] ?? i + 2;
      const id = get(row, cCols.id);
      const label = id || `on row ${rowNo}`;
      if (!id) {
        err("MISSING_FIELD", "Creators", rowNo, `Creator on row ${rowNo} has no ID.`);
        return;
      }
      const key = id.toUpperCase();
      if (creators.has(key)) err("DUPLICATE_CREATOR_ID", "Creators", rowNo, `Creator ID ${id} appears more than once.`);

      const email = get(row, cCols.email);
      if (!email) err("MISSING_CREATOR_EMAIL", "Creators", rowNo, `Creator ${label} has no email address.`);
      else if (!EMAIL_RE.test(email)) err("INVALID_CREATOR_EMAIL", "Creators", rowNo, `Creator ${label} has a malformed email address: "${email}".`);

      const std = parseFeeCell(row[cCols.standardFee!]);
      const max = parseFeeCell(row[cCols.maxFee!]);
      let feesOk = true;
      if (std === null || std < 0) {
        feesOk = false;
        err("INVALID_FEE", "Creators", rowNo, `Creator ${label} has a non-numeric or negative standard fee: "${get(row, cCols.standardFee)}".`);
      }
      if (max === null || max < 0) {
        feesOk = false;
        err("INVALID_FEE", "Creators", rowNo, `Creator ${label} has a non-numeric or negative maximum approved fee: "${get(row, cCols.maxFee)}".`);
      }
      if (feesOk && std! > max!) err("FEE_ORDER", "Creators", rowNo, `Creator ${label} has a standard fee (${std}) above the maximum approved fee (${max}).`);

      if (!creators.has(key)) {
        creators.set(key, {
          id, name: get(row, cCols.name), email, niche: get(row, cCols.niche),
          standardFee: std ?? 0, maxFee: max ?? 0,
        });
      }
    });
  }

  // ---- Invitations ----
  const invitations: RosterInvitation[] = [];
  const seenInvites = new Set<string>();
  let managerEmail: string | null = null;

  if (invitesSheet && inviteColsOk) {
    invitesSheet.rows.forEach((row, i) => {
      if (isBlankRow(row)) return;
      const rowNo = invitesSheet.rowNumbers?.[i] ?? i + 2;
      const id = get(row, iCols.id);
      const label = id || `on row ${rowNo}`;
      if (!id) err("MISSING_FIELD", "Invitations", rowNo, `Invitation on row ${rowNo} has no invite ID.`);
      else if (seenInvites.has(id.toUpperCase())) err("DUPLICATE_INVITE_ID", "Invitations", rowNo, `Invite ID ${id} appears more than once.`);
      else seenInvites.add(id.toUpperCase());

      const mgr = get(row, iCols.managerEmail);
      if (!mgr) err("MISSING_MANAGER_EMAIL", "Invitations", rowNo, `Invitation ${label} has no manager email.`);
      else if (!EMAIL_RE.test(mgr)) err("INVALID_MANAGER_EMAIL", "Invitations", rowNo, `Invitation ${label} has a malformed manager email: "${mgr}".`);
      else if (!managerEmail) managerEmail = mgr;

      const creatorId = get(row, iCols.creator);
      if (!creatorId) {
        err("MISSING_FIELD", "Invitations", rowNo, `Invitation ${label} has no creator ID.`);
        return;
      }
      const creator = creators.get(creatorId.toUpperCase());
      if (!creator) {
        // Only report a missing creator if the Creators sheet itself was readable.
        if (creatorsSheet && creatorColsOk) {
          err("UNKNOWN_CREATOR", "Invitations", rowNo, `Invitation ${label} references creator ${creatorId} who is not in the Creators sheet.`);
        }
        return;
      }
      invitations.push({
        id, creatorId: creator.id, creatorName: creator.name, creatorEmail: creator.email, niche: creator.niche,
        campaign: get(row, iCols.campaign), product: get(row, iCols.product), deliverables: get(row, iCols.deliverables),
        postingDeadline: get(row, iCols.deadline), managerEmail: mgr,
        standardFee: creator.standardFee, maxFee: creator.maxFee,
      });
    });
  }

  if (errors.length > 0) return { ok: false, errors, managerEmail };
  return { ok: true, invitations };
}
