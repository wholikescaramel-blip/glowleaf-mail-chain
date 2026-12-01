// The ONE place that knows the grader's request format. The real format is still TODO (see docs/ASSUMPTIONS.md);
// change this file only when it is known. Everything downstream works on RawRoster + ReplyInput.
import { z } from "zod";
import type { ReplyInput } from "../campaign";
import { parseCsv, parseWorkbook, rosterFromJson, type RawRoster } from "../roster/parse";
import type { ValidationError } from "../roster/validate";

const Rows = z.array(z.record(z.string(), z.unknown()));

const RunBody = z.object({
  creators: Rows.optional(),
  invitations: Rows.optional(),
  /** Alternative to creators/invitations: a base64-encoded .xlsx roster. */
  xlsxBase64: z.string().optional(),
  /** Alternative: the roster as CSV text, one invitation per row with the creator columns alongside. */
  csv: z.string().optional(),
  fileName: z.string().optional(),
  /** Simulated creator replies, in order. */
  replies: z.array(z.object({ inviteId: z.string(), text: z.string(), messageId: z.string().optional() })).optional(),
});

export type AdapterResult =
  | { ok: true; roster: RawRoster; replies: ReplyInput[]; fileName: string | null }
  | { ok: false; errors: ValidationError[] };

const bad = (code: ValidationError["code"], message: string): AdapterResult => ({
  ok: false,
  errors: [{ code, sheet: "request", row: null, message }],
});

export function adaptRunBody(body: unknown): AdapterResult {
  const parsed = RunBody.safeParse(body);
  if (!parsed.success) {
    return bad("BAD_REQUEST", `Request body is not valid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "body"} ${i.message}`).join("; ")}`);
  }
  const b = parsed.data;
  let roster: RawRoster;
  if (b.xlsxBase64) {
    const p = parseWorkbook(Buffer.from(b.xlsxBase64, "base64"));
    if (!p.ok) return bad("UNREADABLE_FILE", p.message);
    roster = p.roster;
  } else if (b.csv) {
    const p = parseCsv(b.csv);
    if (!p.ok) return bad("UNREADABLE_FILE", p.message);
    roster = p.roster;
  } else {
    roster = rosterFromJson({ creators: b.creators, invitations: b.invitations });
  }
  return { ok: true, roster, replies: b.replies ?? [], fileName: b.fileName ?? null };
}
