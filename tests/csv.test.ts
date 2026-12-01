import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { POST as run } from "../app/api/run/route";
import { POST as upload } from "../app/api/upload/route";
import { parseCsv, parseUpload } from "../lib/roster/parse";
import { validateRoster } from "../lib/roster/validate";

const HEADER = "invite_id,creator_id,name,email,niche,standard_fee,max_fee,campaign,deliverables,post_deadline,manager_email";
const csv = (...rows: string[]) => [HEADER, ...rows].join("\n");
const validate = (text: string) => {
  const p = parseCsv(text);
  if (!p.ok) throw new Error(p.message);
  return validateRoster(p.roster);
};
const codes = (r: ReturnType<typeof validate>) => (r.ok ? [] : r.errors.map((e) => e.code));

describe("CSV roster", () => {
  it("a combined CSV validates and splits into creators and invitations", () => {
    const r = validate(csv(
      "INV-001,C001,Asha,asha@example.com,Skincare,10000,14000,Glow,1 Reel,2026-12-15,m@example.com",
      "INV-002,C002,Ravi,ravi@example.com,Skincare,8000,11000,Glow,1 Reel,2026-12-15,m@example.com",
    ));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.invitations.map((i) => [i.id, i.creatorEmail, i.standardFee, i.maxFee])).toEqual([
      ["INV-001", "asha@example.com", 10000, 14000], ["INV-002", "ravi@example.com", 8000, 11000],
    ]);
  });

  it("handles quotes, commas inside fields, CRLF, a BOM and a trailing blank line", () => {
    const text = "\uFEFF" + csv('INV-001,C001,"Kapoor, Riya",riya@example.com,Skincare,"10,000",14000,"Glow, Winter","1 Reel, 2 Stories",2026-12-15,m@example.com').replace(/\n/g, "\r\n") + "\r\n\r\n";
    const r = validate(text);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.invitations[0]).toMatchObject({ creatorName: "Kapoor, Riya", standardFee: 10000, deliverables: "1 Reel, 2 Stories", campaign: "Glow, Winter" });
  });

  it("the same creator on several rows is one creator when the details match", () => {
    const r = validate(csv(
      "INV-001,C001,Asha,asha@example.com,Skincare,10000,14000,Glow,1 Reel,2026-12-15,m@example.com",
      "INV-002,C001,Asha,asha@example.com,Skincare,10000,14000,Other,1 Story,2026-12-20,m@example.com",
    ));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.invitations).toHaveLength(2);
  });

  it("a conflicting repeat of a creator is reported, not silently merged", () => {
    const r = validate(csv(
      "INV-001,C001,Asha,asha@example.com,Skincare,10000,14000,Glow,1 Reel,2026-12-15,m@example.com",
      "INV-002,C001,Asha,other@example.com,Skincare,10000,14000,Glow,1 Reel,2026-12-15,m@example.com",
    ));
    expect(codes(r)).toContain("DUPLICATE_CREATOR_ID");
  });

  it("collects all errors in one pass and reports the CSV line numbers", () => {
    const r = validate(csv(
      "INV-001,C001,Asha,asha@example.com,Skincare,10000,14000,Glow,1 Reel,2026-12-15,m@example.com",
      "INV-002,C002,Ravi,,Skincare,8000,11000,Glow,1 Reel,2026-12-15,m@example.com",
      "INV-003,C003,Meera,meera@example.com,Skincare,9000,7000,Glow,1 Reel,2026-12-15,",
    ));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.map((e) => `${e.code}@${e.row}`)).toEqual(
        expect.arrayContaining(["MISSING_CREATOR_EMAIL@3", "FEE_ORDER@4", "MISSING_MANAGER_EMAIL@4"]),
      );
    }
  });

  it("rejects a CSV that lacks required columns and an empty file, without crashing", () => {
    expect(codes(validate("invite_id,name\nINV-001,Asha"))).toContain("MISSING_COLUMN");
    expect(validate("").ok).toBe(false);
    expect(codes(validate(HEADER))).toContain("EMPTY_INVITATIONS");
  });

  it("the shipped sample file is valid", () => {
    const r = validate(readFileSync("public/sample_roster.csv", "utf8"));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.invitations).toHaveLength(3);
  });

  it("parseUpload picks CSV by file name", async () => {
    const file = new File([csv("INV-001,C001,Asha,asha@example.com,Skincare,10000,14000,Glow,1 Reel,2026-12-15,m@example.com")], "roster.csv", { type: "text/csv" });
    const p = await parseUpload(file);
    expect(p.ok && validateRoster(p.roster).ok).toBe(true);
  });
});

describe("CSV over the API", () => {
  it("POST /api/run accepts a csv string", async () => {
    const res = await run(new Request("http://x/api/run", { method: "POST", body: JSON.stringify({
      csv: csv("INV-001,C001,Asha,asha@example.com,Skincare,10000,14000,Glow,1 Reel,2026-12-15,m@example.com"),
      replies: [{ inviteId: "INV-001", text: "Sounds good" }],
    }) }));
    expect(res.status).toBe(200);
    expect((await res.json()).summary.body).toBe("INV-001 | CONFIRMED | 10000");
  });

  it("POST /api/upload rejects an invalid CSV with 422 before touching the database", async () => {
    const form = new FormData();
    form.set("file", new File([csv("INV-001,C001,Asha,not-an-email,Skincare,10000,14000,Glow,1 Reel,2026-12-15,")], "roster.csv", { type: "text/csv" }));
    const res = await upload(new Request("http://x/api/upload", { method: "POST", body: form }));
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.errors.map((e: { code: string }) => e.code)).toEqual(expect.arrayContaining(["INVALID_CREATOR_EMAIL", "MISSING_MANAGER_EMAIL"]));
  });
});
