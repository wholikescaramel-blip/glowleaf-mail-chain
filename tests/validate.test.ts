import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseWorkbook, rosterFromJson } from "../lib/roster/parse";
import { validateRoster } from "../lib/roster/validate";

const creators = [
  { ID: "C-001", Name: "Asha", Email: "asha@example.com", Niche: "skincare", "Standard Fee": 10000, "Max Fee": 14000 },
  { ID: "C-002", Name: "Ravi", Email: "ravi@example.com", Niche: "fitness", "Standard Fee": 8000, "Max Fee": 11000 },
];
const invitations = [
  { "Invite ID": "INV-001", Creator: "C-001", Campaign: "Winter Glow", Product: "Serum", Deliverables: "1 reel", "Posting Deadline": "2026-12-20", "Manager Email": "mgr@glowleaf.in" },
  { "Invite ID": "INV-002", Creator: "C-002", Campaign: "Winter Glow", Product: "Serum", Deliverables: "1 reel", "Posting Deadline": "2026-12-20", "Manager Email": "mgr@glowleaf.in" },
];
const codes = (r: ReturnType<typeof validateRoster>) => (r.ok ? [] : r.errors.map((e) => e.code));

describe("roster validation", () => {
  it("accepts a clean roster and joins creator data", () => {
    const r = validateRoster(rosterFromJson({ creators, invitations }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.invitations).toHaveLength(2);
      expect(r.invitations[0]).toMatchObject({ id: "INV-001", creatorEmail: "asha@example.com", standardFee: 10000, maxFee: 14000 });
    }
  });

  it("is lenient on header spelling and case", () => {
    const r = validateRoster(
      rosterFromJson({
        creators: [{ " creator_id ": "C-1", NAME: "A", "E-mail": "a@b.co", niche: "x", "standard_fee": "₹10,000", "MAXIMUM APPROVED FEE": 12000 }].map((o) => ({ ...o, Email: undefined })) as never,
        invitations,
      }),
    );
    // "E-mail" squashes to "email" so this should resolve the column; invitations point at unknown creators here.
    expect(codes(r)).toContain("UNKNOWN_CREATOR");
    expect(codes(r)).not.toContain("MISSING_COLUMN");
  });

  it("detects a missing sheet", () => {
    const r = validateRoster(rosterFromJson({ creators }));
    expect(codes(r)).toEqual(["MISSING_SHEET"]);
  });

  it("detects an unknown creator with the documented message shape", () => {
    const bad = [...invitations, { ...invitations[0], "Invite ID": "INV-003", Creator: "C-099" }];
    const r = validateRoster(rosterFromJson({ creators, invitations: bad }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        { code: "UNKNOWN_CREATOR", sheet: "Invitations", row: 4, message: "Invitation INV-003 references creator C-099 who is not in the Creators sheet." },
      ]);
    }
  });

  it("detects a creator with no email and a malformed one", () => {
    const r = validateRoster(
      rosterFromJson({ creators: [{ ...creators[0], Email: "" }, { ...creators[1], Email: "not-an-email" }], invitations }),
    );
    expect(codes(r)).toEqual(["MISSING_CREATOR_EMAIL", "INVALID_CREATOR_EMAIL"]);
  });

  it("detects an invitation with no manager email and a malformed one", () => {
    const r = validateRoster(
      rosterFromJson({ creators, invitations: [{ ...invitations[0], "Manager Email": "" }, { ...invitations[1], "Manager Email": "bad@" }] }),
    );
    expect(codes(r)).toEqual(["MISSING_MANAGER_EMAIL", "INVALID_MANAGER_EMAIL"]);
  });

  it("collects multiple errors in one pass", () => {
    const r = validateRoster(
      rosterFromJson({
        creators: [{ ...creators[0], Email: "" }, { ...creators[1], "Standard Fee": 20000 }],
        invitations: [{ ...invitations[0], "Manager Email": "" }, { ...invitations[1], Creator: "C-404" }, { ...invitations[1] , "Invite ID": "INV-001" }],
      }),
    );
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(
      expect.arrayContaining(["MISSING_CREATOR_EMAIL", "FEE_ORDER", "MISSING_MANAGER_EMAIL", "UNKNOWN_CREATOR", "DUPLICATE_INVITE_ID"]),
    );
  });

  it("rejects non-numeric or negative fees, a missing column, and an empty Invitations sheet", () => {
    expect(codes(validateRoster(rosterFromJson({ creators: [{ ...creators[0], "Standard Fee": "abc" }, { ...creators[1], "Max Fee": -5 }], invitations })))).toEqual(["INVALID_FEE", "INVALID_FEE"]);
    const noCol = creators.map(({ "Max Fee": _m, ...rest }) => rest);
    expect(codes(validateRoster(rosterFromJson({ creators: noCol, invitations })))).toContain("MISSING_COLUMN");
    expect(codes(validateRoster(rosterFromJson({ creators, invitations: [] })))).toEqual(["EMPTY_INVITATIONS"]);
    const blankRows = [{ "Invite ID": "", Creator: "", Campaign: "", Product: "", Deliverables: "", "Posting Deadline": "", "Manager Email": "" }];
    expect(codes(validateRoster(rosterFromJson({ creators, invitations: blankRows })))).toEqual(["EMPTY_INVITATIONS"]);
  });

  it("returns a manager email for the rejection notice when one is valid", () => {
    const r = validateRoster(rosterFromJson({ creators: [{ ...creators[0], Email: "" }, creators[1]], invitations }));
    expect(!r.ok && r.managerEmail).toBe("mgr@glowleaf.in");
  });

  it("parses a real .xlsx file end to end and never throws on garbage", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(creators), "Creators");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(invitations), "invitations ");
    const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const parsed = parseWorkbook(buf);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(validateRoster(parsed.roster).ok).toBe(true);

    const junk = parseWorkbook(new TextEncoder().encode("this is not a spreadsheet"));
    // SheetJS may read plain text as a one-sheet CSV; either way the roster must then fail validation, not crash.
    if (junk.ok) expect(validateRoster(junk.roster).ok).toBe(false);
    else expect(junk.message).toMatch(/could not be read/);
  });
});
