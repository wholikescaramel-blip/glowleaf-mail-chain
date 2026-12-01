# Assumptions

Where the brief was ambiguous, the safest interpretation was chosen and is recorded here.

## Open item
- **Grader input format is unknown** (TODO in section 8 of the brief). `POST /api/run` accepts JSON
  (`creators[]`, `invitations[]`, or `xlsxBase64`, plus optional `replies[]`). All format knowledge is isolated in
  `lib/adapters/runInput.ts`; change only that file once the real format is known.
- On validation failure `/api/run` returns **HTTP 422** (malformed JSON / body: 400), with `emails: []`.
  The manager rejection email is returned separately as `rejectionEmail`.

## Roster
- Required columns: Creators = ID, Name, Email, Standard fee, Maximum approved fee.
  Invitations = Invite ID, Creator, Manager email. Niche, Campaign, Product, Deliverables and Posting deadline are
  optional (the reference sheet `Glowleaf_Input_Template.xlsx` has no Product column); a blank one is left out of the emails.
- Header matching ignores case, spaces and punctuation, with aliases (`Invite ID`/`invite_id`/`InviteID`, ...).
- Fees: any number >= 0 (negative or non-numeric rejected). Zero is allowed because the brief only rejects negatives.
- Creator and invite IDs are matched case-insensitively; a creator with a bad email blocks the whole upload even if no
  invitation references them (the brief says "a creator has no email").
- Excel date cells are rendered as `YYYY-MM-DD`.
- Row numbers in errors are spreadsheet rows (header = row 1).
- Summary goes to the first invitation's manager email (one summary per run).

## State machine
- "Brief" never mentions exclusivity or ad reuse, so any such ask is out-of-brief and escalates.
- A creator **question** (or a vague "let me think") is an unclear reply: one clarification, then a no. The problem statement
  escalates only exclusivity, ad reuse and out-of-brief changes, so a question never escalates.
- A creator who names exactly the fee already on the table is treated as a clear yes to that fee.
- Asking for less than standard: the offer is restated at standard and needs a clear yes. We never go below it.
- "Yes, but 15k" is a counter, not an acceptance.
- "Sounds good" when our last message stated no single fee (e.g. after the clarification, which states none) is **not** a
  deal: we send one `confirm fee` email stating the fee and wait for a clear yes.
- Opt-out after a finished invitation sets `do_not_contact` and keeps the outcome (CONFIRMED stays CONFIRMED).
- DECLINED after R3/R10: R3 sends the required polite no; R10 (unclear twice) sends nothing.
- Reminders go only to creators who have never replied. Silent after the reminder at 90 min -> NO_RESPONSE.
  At 105 min force-close: no reply -> NO_RESPONSE, waiting on a clarification -> DECLINED, replied but never
  confirmed a fee -> NO_RESPONSE. ESCALATED is terminal immediately (the manager now owns it).

## Outbound guard
- The "currency amount above max_fee" check applies to **creator-facing** emails. Escalations to the manager
  legitimately quote the creator's over-max ask verbatim, so they are exempt from that one rule (but not from the
  subject and once-only rules).
- The guard reads every number in the body after removing dates, times and IDs, in any notation (`20k`, `₹20,000`,
  `Rs 20000`, `20000/-`, `1.5 lakh`). Roster text such as a campaign name containing a number larger than the creator's
  max fee would block that invite (fail-closed).

## Test mode
- `replies[]` are consumed per invitation in order, all at t=0, on a virtual clock; silence then runs through the
  45/90/105-minute timers instantly. Offline runs use a keyword classifier (`lib/classify/heuristic.ts`) when no
  `GEMINI_API_KEY` is set; Gemini replaces it in step 6.

## Live flow (step 8)
- Postgres access goes through Drizzle. Tests run the same code and the generated migration (`drizzle/`) on PGlite, a real
  Postgres engine in-process. The Neon WebSocket pool is used in production and has **not** been run against a live Neon
  database from here.
- Extra columns beyond the brief: `invitations.last_stated_fee`, `has_replied`, `closing_sent`, `invite_sent`, `position`,
  `niche`; `messages.processed_at/attempts/next_attempt_at`. `next_action_at` is not stored: the tick derives what is
  due from `runs.created_at` each time.
- Invitations are written first and sent by the tick (`invite_sent`), so a crash never double-sends an invite.
- A reply the classifier cannot read is stored unprocessed and retried with backoff (30s doubling, capped at 10 min).
  Meanwhile that invitation's timers wait, until the hard deadline. After the deadline the summary no longer waits.
- Email is sent inside the database transaction that records it. If a send succeeds and the commit then fails, a retry
  could repeat that one email. Row locks (`FOR UPDATE SKIP LOCKED`) prevent two ticks doing the same work.
- The tick runs every 5 minutes, so the summary can land up to ~5 minutes after a threshold; with defaults the
  force-close at 105 min leaves that slack inside the 120 min ceiling.
- `MAIL_MODE=fake` keeps its mailbox in process memory, so the live upload flow only makes sense with `MAIL_MODE=gmail`.

## Gemini (deployment findings)
- Model: `gemini-3.5-flash-lite` (about 1.2 s per reply). `gemini-3.8-flash` and `gemini-3.7-flash` returned 503
  "high demand" repeatedly and `gemini-2.5-flash` / `2.0-flash` are retired, so they are not used.
- The classifier retries momentary 429/5xx errors twice (0.4 s, 1.2 s). Permanent errors (bad key, unknown model) are not retried.
- Live tick: if Gemini is still unavailable the reply stays unprocessed and is retried with backoff (never guessed).
- Test-mode `/api/run` only: if Gemini is still unavailable it labels with the offline keyword classifier, because
  that endpoint is one-shot and has no later tick. The state machine still makes every decision.

## CSV roster
- `POST /api/upload` (and the dashboard's Live tab) accept `.csv` as well as `.xlsx`. `POST /api/run` accepts a `csv` string.
- A CSV is one table: one invitation per row with the creator's columns alongside
  (`invite_id, creator_id, name, email, niche, standard_fee, max_fee, campaign, deliverables, post_deadline, manager_email`;
  sample at `/sample_roster.csv`). It is split into the Creators and Invitations sheets before validation.
- A creator repeated on several rows is treated as one creator only when every creator field matches; a conflicting repeat is
  reported as `DUPLICATE_CREATOR_ID`. Error row numbers are CSV line numbers (header = line 1).

## What escalates (rubric review after the first live run)
- Escalation is only for R8 (exclusivity, ad reuse) and R9 (extra deliverables, a changed deadline, a product swap).
  Nothing else escalates: not a fee ask, not a question, not a vague reply.
- A fee ask above max never escalates: counter once at exactly max (R3), then a polite no if they still want more.
- The classifier used to list any extra thing a creator mentioned ("freedom for creativity", "share your past work") as an
  out-of-brief request, which escalated an ordinary over-max fee ask. `verify.ts` now keeps only R9-type requests, and the
  prompt says the same. Both are covered by tests built from the real live-run replies.
- Exclusivity and ad reuse follow the problem statement exactly: if the creator asks and the brief does not mention it, the
  system neither agrees nor refuses; it escalates (R8). If the brief itself mentions it, it is not a gap in the brief:
  a brief that rules it out ("no exclusivity", "organic use only") gets a polite no (DECLINED); a brief that includes it
  is already in scope and the normal fee rules run. The brief is read only from the roster's campaign, product and
  deliverables text (`lib/brief.ts`), never from the creator's message. No setting overrides the statement.
- Gemini free tier allows 15 requests/minute per model. A burst of replies can return 429; the tick leaves those replies
  unprocessed and retries with backoff (30 s doubling, capped at 10 min).
- Model fallback: `GEMINI_FALLBACK_MODELS` (comma separated) are tried in order when the primary model returns 429 or 5xx.
  Each model has its own capacity and free-tier quota, so this both survives an overloaded model and spreads the load.

## Creative freedom (decided after the second live run)
- A creator who asks for creative freedom over how they make the content ("I need freedom for creativity") is not rejected
  and not escalated straight away. Money comes first: the fee rules run as normal (R2/R3). The ask is remembered
  (`invitations.creative_ask`).
- If the fee then works out (they accept the standard fee, a fee within the maximum, or our counter at the maximum), the deal is
  **not** confirmed. The invitation is flagged ESCALATED with "Creator agreed to ₹X but also wants creative freedom over the
  content", and the manager decides. If the fee does not work out (still above the maximum after the one counter), they are
  rejected and the creative-freedom ask never reaches the manager.
- The counter at the maximum is worded as "Is there any chance it could work for you within that range?". It states only the
  maximum, never the creator's own ask (R4).
