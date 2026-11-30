import { asc, eq } from "drizzle-orm";
import { getDb } from "../../../../lib/db/client";
import { events, invitations, messages, runs } from "../../../../lib/db/schema";

export const dynamic = "force-dynamic";

/** Status for the dashboard: the run, every invitation, the audit trail, and the mail as sent. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const db = getDb();
    const [run] = await db.select().from(runs).where(eq(runs.id, id));
    if (!run) return Response.json({ ok: false, errors: [{ code: "NOT_FOUND", message: `No run ${id}.` }] }, { status: 404 });
    const [inv, evs, msgs] = await Promise.all([
      db.select().from(invitations).where(eq(invitations.runId, id)).orderBy(asc(invitations.position)),
      db.select().from(events).where(eq(events.runId, id)).orderBy(asc(events.id)),
      db.select().from(messages).where(eq(messages.runId, id)).orderBy(asc(messages.id)),
    ]);
    return Response.json({ ok: true, run, invitations: inv, events: evs, messages: msgs });
  } catch (e) {
    return Response.json({ ok: false, errors: [{ code: "INTERNAL", message: e instanceof Error ? e.message : "Unexpected error." }] }, { status: 500 });
  }
}
