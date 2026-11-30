import { Pool, neonConfig } from "@neondatabase/serverless";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

/** Any Drizzle Postgres database with our schema: Neon in production, PGlite in tests. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let cached: Db | undefined;

/** Neon over WebSockets (a Pool, because the tick needs real transactions and row locks). Serverless-safe: no module state beyond the pool. */
export function getDb(url = process.env.DATABASE_URL): Db {
  if (cached) return cached;
  if (!url) throw new Error("DATABASE_URL is not set.");
  if (typeof WebSocket === "undefined") {
    // Node < 22 has no global WebSocket; Vercel's current runtimes do.
    throw new Error("A global WebSocket is required (Node 22+).");
  }
  neonConfig.webSocketConstructor = WebSocket;
  cached = drizzle({ client: new Pool({ connectionString: url }), schema }) as unknown as Db;
  return cached;
}
