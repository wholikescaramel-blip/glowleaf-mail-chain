import { desc, sql } from "drizzle-orm";
import type { Db } from "./client";
import { invitations, runs } from "./schema";

/** Recent runs, newest first, with a count per final state (for the dashboard's run list). */
export async function listRuns(db: Db, limit = 30) {
  return db
    .select({
      id: runs.id,
      status: runs.status,
      createdAt: runs.createdAt,
      summarySentAt: runs.summarySentAt,
      sourceFileName: runs.sourceFileName,
      total: sql<number>`count(${invitations.id})::int`,
      confirmed: sql<number>`count(*) filter (where ${invitations.state} = 'CONFIRMED')::int`,
      declined: sql<number>`count(*) filter (where ${invitations.state} = 'DECLINED')::int`,
      noResponse: sql<number>`count(*) filter (where ${invitations.state} = 'NO_RESPONSE')::int`,
      escalated: sql<number>`count(*) filter (where ${invitations.state} = 'ESCALATED')::int`,
    })
    .from(runs)
    .leftJoin(invitations, sql`${invitations.runId} = ${runs.id}`)
    .groupBy(runs.id)
    .orderBy(desc(runs.createdAt))
    .limit(limit);
}
