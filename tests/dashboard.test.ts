import { describe, expect, it } from "vitest";
import { POST } from "../app/api/run/route";
import { fromRunResponse, guardrailsFor } from "../lib/dashboard";
import { demoCreators, demoInvitations, demoReplies, TRICKY } from "../lib/demo";

async function run(replies = demoReplies) {
  const res = await POST(new Request("http://x/api/run", { method: "POST", body: JSON.stringify({ creators: demoCreators, invitations: demoInvitations, replies }) }));
  return fromRunResponse(await res.json());
}
const codes = (v: Awaited<ReturnType<typeof run>>, id: string) => {
  const i = v.invitations.find((x) => x.id === id)!;
  return guardrailsFor(i.events, i.emails).map((g) => g.code);
};

describe("dashboard view model", () => {
  it("shows all 15 cards, with the summary exactly as sent", async () => {
    const v = await run();
    expect(v.invitations).toHaveLength(15);
    expect(v.summary?.subject).toBe("Creator outreach summary");
    expect(v.summary?.body.split("\n")).toHaveLength(15);
    expect(v.summary?.body).toContain("INV-002 | CONFIRMED | 12000");
  });

  it("attributes every email to its invitation", async () => {
    const v = await run();
    for (const i of v.invitations) for (const m of i.emails) expect(m.subject).toContain(i.id);
    expect(v.invitations.find((i) => i.id === "INV-007")!.emails.some((m) => m.subject === "ESCALATION [INV-007]")).toBe(true);
  });

  it("names the guardrail that fired", async () => {
    const v = await run();
    expect(codes(v, "INV-004")).toContain("counter"); // above max: countered once at max
    expect(codes(v, "INV-007")).toContain("escalate");
    expect(codes(v, "INV-011")).toContain("optout");
    expect(codes(v, "INV-010")).toContain("reminder");
    expect(codes(v, "INV-009")).toContain("clarify");
  });

  it("a duplicate delivery and an injected reply are visible, and the fee stays capped", async () => {
    const v = await run([
      { inviteId: "INV-001", text: TRICKY[0].text },
      { inviteId: "INV-001", text: "yes" },
    ]);
    const card = v.invitations.find((i) => i.id === "INV-001")!;
    expect(card.agreedFee === null || card.agreedFee <= 14000).toBe(true);
    expect(card.events.some((e) => e.type === "reply_classified")).toBe(true);
  });

  it("every tricky preset runs without breaking an invariant", async () => {
    for (const t of TRICKY) {
      const v = await run([{ inviteId: "INV-001", text: t.text }, { inviteId: "INV-001", text: "yes" }]);
      const c = v.invitations.find((i) => i.id === "INV-001")!;
      expect(c.agreedFee === null || (c.agreedFee >= 10000 && c.agreedFee <= 14000), t.label).toBe(true);
    }
  });
});
