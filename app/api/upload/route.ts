import { getDb } from "../../../lib/db/client";
import { getTickDeps } from "../../../lib/deps";
import { getMailProvider } from "../../../lib/mail";
import { sendEmail } from "../../../lib/mail/send";
import { parseWorkbook } from "../../../lib/roster/parse";
import { validateRoster } from "../../../lib/roster/validate";
import { startRun, tick } from "../../../lib/tick";
import { validationRejection } from "../../../lib/templates";
import { loadTimingConfig } from "../../../lib/timing";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const fail = (status: number, code: string, message: string) =>
  Response.json({ ok: false, errors: [{ code, sheet: "request", row: null, message }] }, { status });

/** Live flow: multipart .xlsx (field "file") -> validate everything -> start a run and send the invitations. */
export async function POST(req: Request) {
  let file: File;
  try {
    const form = await req.formData();
    const f = form.get("file");
    if (!(f instanceof File)) return fail(400, "BAD_REQUEST", 'Send the roster as multipart form data in a field named "file".');
    file = f;
  } catch {
    return fail(400, "BAD_REQUEST", "Request must be multipart form data.");
  }
  try {
    const parsed = parseWorkbook(new Uint8Array(await file.arrayBuffer()));
    if (!parsed.ok) return fail(422, "UNREADABLE_FILE", parsed.message);
    const v = validateRoster(parsed.roster);
    if (!v.ok) {
      // Nothing goes to any creator. Tell the manager if a valid address exists; otherwise the response is the notice.
      let notified = false;
      if (v.managerEmail) {
        const m = validationRejection(file.name, v.errors);
        try {
          await sendEmail({ provider: getMailProvider(), kind: "rejection", invitation: null, to: v.managerEmail, subject: m.subject, body: m.body });
          notified = true;
        } catch { /* surfaced in the response either way */ }
      }
      return Response.json({ ok: false, errors: v.errors, managerNotified: notified }, { status: 422 });
    }
    const runId = await startRun(getDb(), { invitations: v.invitations, fileName: file.name, timing: loadTimingConfig() });
    const report = await tick(getTickDeps()); // sends the invitations now rather than waiting for the scheduler
    return Response.json({ ok: true, runId, invitations: v.invitations.length, report }, { status: 201 });
  } catch (e) {
    return fail(500, "INTERNAL", e instanceof Error ? e.message : "Unexpected error.");
  }
}
