import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { POST } from "../app/api/run/route";
import { parseWorkbook } from "../lib/roster/parse";
import { validateRoster } from "../lib/roster/validate";
import { invite } from "../lib/templates";

// Exactly the shape of the reference sheet "Glowleaf_Input_Template.xlsx" (no product column, snake_case headers).
const creators = [{ creator_id: "C001", name: "Riya Kapoor", email: "riya.kapoor@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 14000 }];
const invitations = [{ invite_id: "INV-001", creator_id: "C001", campaign: "Glow Serum Launch", deliverables: "1 Reel and 2 Stories", post_deadline: "2026-12-15", manager_email: "manager@example.com" }];

function workbook(): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(creators), "Creators");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(invitations), "Invitations");
  return XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

describe("reference template format", () => {
  it("an .xlsx in the template's shape validates", () => {
    const p = parseWorkbook(workbook());
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const v = validateRoster(p.roster);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.invitations[0]).toMatchObject({ id: "INV-001", creatorId: "C001", creatorEmail: "riya.kapoor@example.com", standardFee: 10000, maxFee: 14000, product: "", postingDeadline: "2026-12-15" });
  });

  it("the invite reads cleanly without a product", () => {
    const body = invite({ invId: "INV-001", creatorName: "Riya Kapoor", campaign: "Glow Serum Launch", product: "", deliverables: "1 Reel and 2 Stories", postingDeadline: "2026-12-15" }, 10000).body;
    expect(body).toContain('our "Glow Serum Launch" campaign.');
    expect(body).not.toMatch(/undefined|\(\)|for \./);
  });

  it("JSON in the template's keys works on /api/run", async () => {
    const res = await POST(new Request("http://x/api/run", { method: "POST", body: JSON.stringify({ creators, invitations, replies: [{ inviteId: "INV-001", text: "Sounds good" }] }) }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.summary.body).toBe("INV-001 | CONFIRMED | 10000");
  });

  it("a genuinely required column is still enforced", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(creators.map(({ max_fee: _m, ...r }) => r)), "Creators");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(invitations), "Invitations");
    const p = parseWorkbook(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    if (!p.ok) throw new Error("parse");
    const v = validateRoster(p.roster);
    expect(!v.ok && v.errors.map((e) => e.code)).toContain("MISSING_COLUMN");
  });
});
