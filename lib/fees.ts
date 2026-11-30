// Fee parsing and comparison helpers. Pure functions, no I/O.

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";

/** Parse a roster fee cell. Accepts 12000, "12,000", "₹12,000", "Rs 12000". Returns null if not a number. */
export function parseFeeCell(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^(₹|rs\.?|inr)\s*/i, "").replace(/\/-$/, "").replace(/,/g, "");
  if (cleaned === "" || !/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

const AMOUNT_RE =
  /(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{2,3})+|\d+(?:\.\d+)?)\s*(k\b|thousand\b|lakhs?\b|lacs?\b|\/-)?/gi;

/**
 * Every number in the text, normalised: "12k" -> 12000, "₹1,50,000" -> 150000,
 * "1.5 lakh" -> 150000, "12000/-" -> 12000. Invite IDs like INV-004 are ignored.
 */
export function extractAmounts(text: string): number[] {
  const stripped = text.replace(/\b[A-Za-z]{1,10}-\d+\b/g, " ");
  const out: number[] = [];
  for (const m of stripped.matchAll(AMOUNT_RE)) {
    let n = Number(m[1].replace(/,/g, ""));
    const unit = (m[2] ?? "").toLowerCase();
    if (unit === "k" || unit === "thousand") n *= 1000;
    else if (unit.startsWith("lakh") || unit.startsWith("lac")) n *= 100000;
    if (Number.isFinite(n)) out.push(Math.round(n));
  }
  return out;
}

/** Remove dates and times so their digits are not mistaken for money. */
function stripDatesAndTimes(text: string): string {
  return text
    .replace(/\b\d{4}-\d{2}-\d{2}(T[\d:.Z+-]+)?\b/g, " ")
    .replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g, " ")
    .replace(new RegExp(`\\b\\d{1,2}(st|nd|rd|th)?\\s+(${MONTHS})[a-z]*\\.?,?(\\s+\\d{2,4})?\\b`, "gi"), " ")
    .replace(new RegExp(`\\b(${MONTHS})[a-z]*\\.?\\s+\\d{1,2}(st|nd|rd|th)?,?(\\s+\\d{2,4})?\\b`, "gi"), " ")
    .replace(/\b\d{1,2}:\d{2}(\s?[ap]m)?\b/gi, " ");
}

/** Amounts the outbound guard compares against max_fee: every number left after stripping dates and IDs. */
export function findGuardAmounts(body: string): number[] {
  return extractAmounts(stripDatesAndTimes(body));
}

/** True if `fee` literally appears in the text in any supported notation. */
export function feeAppearsInText(fee: number, text: string): boolean {
  return extractAmounts(text).includes(Math.round(fee));
}

export function formatFee(fee: number): string {
  return `₹${fee.toLocaleString("en-IN")}`;
}

export const isWithinCeiling = (fee: number, maxFee: number) => fee <= maxFee;
