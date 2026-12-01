import { getClassifier } from "./classify";
import { getDb } from "./db/client";
import { getMailProvider } from "./mail";
import { loadExclusivityPolicy } from "./policy";
import type { TickDeps } from "./tick";
import { loadTimingConfig } from "./timing";

/** Production wiring from env vars. */
export function getTickDeps(): TickDeps {
  return { db: getDb(), mail: getMailProvider(), classify: getClassifier(), timing: loadTimingConfig(), exclusivityPolicy: loadExclusivityPolicy() };
}
