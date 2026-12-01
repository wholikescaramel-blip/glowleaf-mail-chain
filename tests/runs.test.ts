import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../lib/db/client";
import { listRuns } from "../lib/db/queries";
import * as schema from "../lib/db/schema";
import { rosterFromJson } from "../lib/roster/parse";
import { validateRoster } from "../lib/roster/validate";
import { startRun } from "../lib/tick";
import { DEFAULT_TIMING } from "../lib/timing";

const roster = (n: number) => {
  const v = validateRoster(rosterFromJson({
    creators: Array.from({ length: n }, (_, i) => ({ ID: `C${i}`, Name: `N${i}`, Email: `c${i}@x.com`, "Standard Fee": 10000, "Max Fee": 14000 })),
    invitations: Array.from({ length: n }, (_, i) => ({ "Invite ID": `INV-${i}`, Creator: `C${i}`, "Manager Email": "m@x.com" })),
  }));
  if (!v.ok) throw new Error("fixture");
  return v.invitations;
};

let db: Db;
beforeAll(async () => {
  const d = drizzle(new PGlite(), { schema });
  await migrate(d, { migrationsFolder: "./drizzle" });
  db = d as unknown as Db;
}, 60000);

describe("listRuns", () => {
  it("returns saved runs newest first with counts, and survives having no runs", async () => {
    expect(await listRuns(db)).toEqual([]);
    await startRun(db, { invitations: roster(2), timing: DEFAULT_TIMING, now: new Date("2026-12-01T10:00:00Z"), fileName: "a.csv" });
    await startRun(db, { invitations: roster(3), timing: DEFAULT_TIMING, now: new Date("2026-12-01T11:00:00Z"), fileName: "b.xlsx" });
    const list = await listRuns(db);
    expect(list.map((r) => [r.sourceFileName, r.total, r.status])).toEqual([["b.xlsx", 3, "RUNNING"], ["a.csv", 2, "RUNNING"]]);
    expect(list[0]).toMatchObject({ confirmed: 0, escalated: 0, declined: 0, noResponse: 0 });
  }, 60000);
});
