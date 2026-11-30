import { timingSafeEqual } from "node:crypto";
import { getTickDeps } from "../../../lib/deps";
import { tick } from "../../../lib/tick";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (status: number, body: unknown) => Response.json(body, { status });

function authorised(req: Request): boolean {
  const secret = process.env.TICK_SECRET;
  const given = req.headers.get("x-tick-secret");
  if (!secret || !given) return false;
  const a = Buffer.from(secret), b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The only protected route. Called every 5 minutes by GitHub Actions. */
export async function POST(req: Request) {
  if (!authorised(req)) return json(401, { ok: false, errors: [{ code: "UNAUTHORIZED", message: "Missing or wrong x-tick-secret." }] });
  try {
    return json(200, { ok: true, report: await tick(getTickDeps()) });
  } catch (e) {
    return json(500, { ok: false, errors: [{ code: "INTERNAL", message: e instanceof Error ? e.message : "Tick failed." }] });
  }
}
