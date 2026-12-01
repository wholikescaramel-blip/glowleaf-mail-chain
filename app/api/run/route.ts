import { adaptRunBody } from "../../../lib/adapters/runInput";
import { getClassifier } from "../../../lib/classify";
import { loadExclusivityPolicy } from "../../../lib/policy";
import { runFromRoster } from "../../../lib/run";
import { loadTimingConfig } from "../../../lib/timing";

export const dynamic = "force-dynamic";

const fail = (status: number, code: string, message: string) =>
  Response.json({ ok: false, errors: [{ code, sheet: "request", row: null, message }], emails: [] }, { status });

/** Test-mode run: whole campaign, synchronously, against the fake mail provider. */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail(400, "BAD_REQUEST", "Request body must be valid JSON.");
  }
  try {
    const input = adaptRunBody(body);
    if (!input.ok) return Response.json({ ...input, emails: [] }, { status: 400 });

    const outcome = await runFromRoster({
      roster: input.roster,
      replies: input.replies,
      fileName: input.fileName,
      classify: getClassifier(process.env, { offlineFallback: true }),
      timing: loadTimingConfig(),
      exclusivityPolicy: loadExclusivityPolicy(),
    });
    if (!outcome.ok) return Response.json(outcome, { status: 422 });
    const { summary, invitations, emails, events, warnings } = outcome;
    return Response.json({
      ok: true,
      summary,
      invitations: invitations.map((i) => ({ id: i.id, state: i.state, agreedFee: i.agreedFee })),
      emails: emails.map((e) => ({ to: e.to, subject: e.subject, body: e.body })),
      events,
      warnings,
    });
  } catch (e) {
    return fail(500, "INTERNAL", e instanceof Error ? e.message : "Unexpected error.");
  }
}
