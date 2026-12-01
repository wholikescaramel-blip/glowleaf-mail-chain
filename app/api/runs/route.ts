import { getDb } from "../../../lib/db/client";
import { listRuns } from "../../../lib/db/queries";

export const dynamic = "force-dynamic";

/** Recent runs, newest first, so the dashboard can reopen any of them after a refresh. */
export async function GET() {
  try {
    return Response.json({ ok: true, runs: await listRuns(getDb()) });
  } catch (e) {
    return Response.json({ ok: false, errors: [{ code: "INTERNAL", message: e instanceof Error ? e.message : "Unexpected error." }] }, { status: 500 });
  }
}
