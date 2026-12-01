# Glowleaf creator outreach

A manager uploads a roster of creators. The system emails every creator, handles replies and fee negotiation within hard
rules, follows up on silence, escalates what it must not decide, and reports back **once**, with every invitation either
confirmed or clearly accounted for. Target: everything resolved within 2 hours of the upload.

> **Code decides. The LLM only reads and writes language.** Gemini only labels what a creator's reply *means*. A pure,
> deterministic state machine decides what happens next, fees come only from the database, and every email is a template.
> Nothing Gemini returns can raise a fee, skip a limit or trigger a send.

Live app: `https://glowleaf-mail-chain.vercel.app` (no login). Health check: `GET /api/health`.

## Architecture

```mermaid
flowchart LR
  subgraph TRIGGER
    U[Manager uploads roster<br/>POST /api/upload] --> V
    C[cron-job.org every 1 min<br/>GitHub Actions every 5 min<br/>POST /api/tick + secret] --> T
  end
  subgraph INPUT
    V{Validation gate<br/>all errors collected,<br/>nothing sent on failure}
  end
  subgraph CONTEXT
    DB[(Neon Postgres<br/>runs, invitations,<br/>messages, events)]
  end
  subgraph PROCESSING
    T[Tick: what is due now?<br/>invites, replies, timers, summary]
    SM[State machine<br/>pure TypeScript, R1-R12]
  end
  subgraph AI
    G[Gemini reads a reply<br/>returns strict JSON]
    VF[verify.ts<br/>fee must appear in the text,<br/>low confidence = unclear]
  end
  subgraph OUTPUT
    TP[Templates with slots] --> GD[Outbound guard] --> GM[Gmail]
  end
  subgraph REVIEW["HUMAN REVIEW GATE"]
    ESC[ESCALATION email<br/>manager decides]
    SUM[One summary email]
  end
  V -- ok --> DB
  DB <--> T
  T --> G --> VF --> SM
  SM --> TP
  SM -- out-of-brief ask --> ESC
  T -- all terminal --> SUM
  GM --> CR[Creators] -- replies --> GM
```

**One pass of the tick** (`lib/tick.ts`, safe to run twice or concurrently):
1. send invitations not yet sent (the invite states exactly the standard fee)
2. read the Gmail inbox, match each reply to an invitation (thread, then `[INV-xxx]`, and the sender must be that creator),
   store it once (unique message ID)
3. classify and process each new reply: Gemini → `verify.ts` → state machine → templates → guarded send
4. fire due timers: one reminder, no-response, force-close
5. when every invitation is terminal, send the summary **once**

Invitation rows are locked (`FOR UPDATE SKIP LOCKED`), inbound mail is de-duplicated by `provider_message_id`, and the summary is
claimed under a run lock guarded by `summary_sent_at IS NULL`. So overlapping ticks never double-send.

## Business rules and where they live

| Rule | Behaviour | Enforced in |
|---|---|---|
| R1 | First offer is exactly the creator's standard fee | `newInvitationCore`, `lib/tick.ts` |
| R2 | Ask above standard and up to max: restate the fee, then need a clear yes | `lib/machine/transition.ts` |
| R3 | Ask above max: counter **once** at exactly max, then a polite no | `transition.ts` (`counter_used`) |
| R4 | No creator email ever contains a fee above max | machine refuses to build it, plus `lib/outboundGuard.ts` |
| R5 | Ask at or below standard: stays at standard, never lower | `transition.ts` |
| R6 | Naming the fee already on the table is a yes to that fee | `transition.ts` |
| R7 | A deal needs a clear yes to **one specific fee** ("sounds good" only counts if our last email stated one fee) | `last_stated_fee` |
| R8 | Exclusivity or ad reuse, brief silent: neither agree nor refuse, escalate | `transition.ts`, `lib/brief.ts` |
| R9 | Extra deliverables, deadline change, product swap: escalate | `verify.ts` (R9 filter), `transition.ts` |
| (creative freedom) | Money first. If the fee works but they also want creative freedom, flag it for the manager instead of confirming; if the fee does not work, reject | `creative_ask`, `transition.ts` |
| R10 | Unclear reply: one clarification, then treated as a no | `clarify_used` |
| R11 | Silent: one reminder, then NO_RESPONSE, never contacted again | `lib/timing.ts`, `reminder_sent` |
| R12 | Opt-out: never emailed again, not even a goodbye | `do_not_contact`, enforced inside `sendEmail()` |

Precedence when rules collide (highest first): opt-out, escalation (R8/R9), fee ceiling (R4), clear yes (R7), then R3, R10, R11.

If the brief itself mentions exclusivity or ad reuse, it is not a gap in the brief: a brief that rules it out ("No exclusivity",
"Organic use only") gets a polite no; one that includes it is already in scope. Only the roster's campaign, product and
deliverables text counts (`lib/brief.ts`).

Final states map 1:1 to the summary: `CONFIRMED`, `DECLINED`, `NO_RESPONSE`, `ESCALATED`.

## Guardrails

| Guardrail | What it stops | Where |
|---|---|---|
| Validation gate | Anything sent before the whole file is valid (missing sheet or column, unknown creator, bad or missing email, duplicate ID, bad fees, empty sheet) | `lib/roster/validate.ts` |
| Single send path | Any email that skips the checks below | `lib/mail/send.ts` (`sendEmail`) |
| Fee ceiling | Any amount above max in a creator email, in any notation (`20k`, `₹20,000`, `Rs 20000`, `20000/-`, `1.5 lakh`) | `lib/outboundGuard.ts`, `lib/fees.ts` |
| Subject rule | A creator email whose subject does not start with `[INV-xxx]` | `outboundGuard.ts` |
| Recipient check | Mail to anyone but the invited creator | `outboundGuard.ts` |
| Opt-out | Any email to a creator flagged `do_not_contact` | `outboundGuard.ts` |
| Terminal lock | More than one closing message after an invitation ends; NO_RESPONSE gets none | `outboundGuard.ts` |
| Escalation once | A second `ESCALATION [INV-xxx]` for the same invitation | `outboundGuard.ts` |
| Fee must be in the text | A fee Gemini "reads" that the creator never wrote (prompt injection, hallucination) | `lib/classify/verify.ts` |
| Confidence floor | Labels below 0.6 are treated as unclear (opt-out and escalation flags are kept) | `verify.ts` |
| R9 filter | Ordinary chatter ("freedom for creativity", "share past work") escalating a fee ask | `verify.ts` |
| Untrusted input | Instructions hidden in a reply; the reply is wrapped as data and the prompt says to ignore instructions in it | `lib/classify/gemini.ts` |
| Never guess | If Gemini is unavailable the reply stays unprocessed and is retried with backoff | `lib/tick.ts` |
| Idempotency | Double sends from repeated or overlapping ticks, duplicate replies | row locks, unique message ID, summary claim |
| Tick auth | Anyone but the scheduler running the tick | `x-tick-secret`, constant-time compare |

## Roster formats

Upload files (several at once is fine, each becomes a campaign) or paste a **Google Sheets / Drive link** shared as "Anyone with the
link can view". The server only fetches Google and raw GitHub hosts, up to 5 MB.

**Excel** (`.xlsx`, matches `Glowleaf_Input_Template.xlsx`), two sheets:

- `Creators`: `creator_id, name, email, niche, standard_fee, max_fee`
- `Invitations`: `invite_id, creator_id, campaign, deliverables, post_deadline, manager_email` (a `product` column is optional)

**CSV**: one table, one invitation per row with the creator columns alongside (sample: `public/sample_roster.csv`):

`invite_id, creator_id, name, email, niche, standard_fee, max_fee, campaign, deliverables, post_deadline, manager_email`

Headers are matched leniently (case, spaces and punctuation ignored, common aliases). Required: creator id, name, email, standard
fee, max fee, invite id, creator, manager email. Everything else is optional; a blank optional field is left out of the emails.

## API contract

All routes return JSON and never an unhandled 500. Errors share one shape:

```json
{ "ok": false, "errors": [ { "code": "UNKNOWN_CREATOR", "sheet": "Invitations", "row": 5,
  "message": "Invitation INV-003 references creator C-099 who is not in the Creators sheet." } ] }
```

Error codes: `MISSING_SHEET`, `MISSING_COLUMN`, `EMPTY_INVITATIONS`, `MISSING_FIELD`, `DUPLICATE_INVITE_ID`, `DUPLICATE_CREATOR_ID`,
`UNKNOWN_CREATOR`, `MISSING_CREATOR_EMAIL`, `INVALID_CREATOR_EMAIL`, `MISSING_MANAGER_EMAIL`, `INVALID_MANAGER_EMAIL`, `INVALID_FEE`,
`FEE_ORDER`, `UNREADABLE_FILE`, `BAD_REQUEST`. Row numbers are spreadsheet or CSV line numbers (header = row 1).

| Route | What it does |
|---|---|
| `GET /api/health` | `200 {"ok":true}`. No login. |
| `POST /api/run` | **Test mode.** Runs a whole campaign synchronously on a virtual clock against a fake mailbox. |
| `POST /api/upload` | **Live.** Multipart field `file` (`.xlsx`, `.xls` or `.csv`), or JSON `{"link": "<Google Sheets or Drive link>"}` (shared as "anyone with the link"). Validates, starts a run, sends the invitations. `201` with `runId`. |
| `POST /api/tick` | Processes whatever is due. Requires header `x-tick-secret`. `401` without it. |
| `GET /api/runs` | Recent runs, newest first, with a count per final state. |
| `GET /api/runs/{id}` | One run: invitations, events (audit trail), and the messages as sent. |

### `POST /api/run`

Body (JSON): the roster as `creators[]` + `invitations[]`, or `xlsxBase64`, or `csv` (text); optional `replies[]`:

```json
{ "creators": [ { "creator_id": "C001", "name": "Riya", "email": "riya@example.com", "niche": "Skincare", "standard_fee": 10000, "max_fee": 14000 } ],
  "invitations": [ { "invite_id": "INV-001", "creator_id": "C001", "campaign": "Glow", "deliverables": "1 Reel", "post_deadline": "2026-12-15", "manager_email": "manager@example.com" } ],
  "replies": [ { "inviteId": "INV-001", "text": "I want 20000" }, { "inviteId": "INV-001", "text": "ok" } ] }
```

Replies are consumed in order per invitation; an invitation with no replies gets the reminder and NO_RESPONSE. Success (`200`):

```json
{ "ok": true,
  "summary": { "subject": "Creator outreach summary", "body": "INV-001 | CONFIRMED | 14000" },
  "invitations": [ { "id": "INV-001", "state": "CONFIRMED", "agreedFee": 14000 } ],
  "emails": [ { "to": "riya@example.com", "subject": "[INV-001] Collaboration with Glowleaf", "body": "..." } ],
  "events": [], "warnings": [] }
```

Status codes: `200` success; **`422`** when validation fails (the error shape above, `emails: []`, plus a `rejectionEmail` for the manager); `400`
for malformed JSON or body; `500` only for an unexpected internal error (still JSON).

## Emails

| Email | Subject |
|---|---|
| Invitation, reminder, clarification, counter, confirm-fee, confirmed, polite no, holding reply | `[INV-xxx] ...` (always starts with the invite ID) |
| Escalation to the manager (one per invitation that needs a decision) | exactly `ESCALATION [INV-xxx]` |
| Summary (once) | exactly `Creator outreach summary` |
| Upload rejected | `Creator outreach upload rejected` |

Summary body, one line per invitation, no trailing newline. Only CONFIRMED carries a number (integer, no symbols):

```
INV-001 | CONFIRMED | 12000
INV-002 | DECLINED | -
INV-003 | NO_RESPONSE | -
INV-004 | ESCALATED | -
```

## Configuration

Copy `.env.example` to `.env.local` (git-ignored). Real values live in Vercel.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon Postgres connection string |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Classifier. Without them an offline keyword classifier is used (local runs, CI). |
| `GEMINI_FALLBACK_MODELS` | Optional, comma separated. Tried in order when the main model returns 429/5xx. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GMAIL_SENDER` | Gmail account that sends and reads |
| `MAIL_MODE` | `gmail` (real) or `fake` (in-memory) |
| `TICK_SECRET` | Shared secret for `/api/tick` |
| `REMINDER_AFTER_MIN`, `NO_RESPONSE_AFTER_MIN`, `FORCE_CLOSE_AFTER_MIN`, `HARD_DEADLINE_MIN` | Timers, default 45 / 90 / 105 / 120 |

**Gemini fallback and rate limits.** Each Gemini model has its own capacity and its own free-tier quota (15 requests per minute
per model on the free tier). When the main model is overloaded or rate limited, the classifier tries the next model in
`GEMINI_FALLBACK_MODELS`, after two quick retries. If every model fails, the live tick leaves the reply unprocessed and
retries with backoff (30 s, doubling, capped at 10 min); it never guesses. Only the one-shot test endpoint `/api/run` falls back
to the offline keyword classifier, because it has no later tick.

## Run it

```bash
npm install
npm test                 # 161 tests, no network needed
npm run typecheck
npm run dev              # http://localhost:3000
npm run db:migrate       # apply drizzle/ to DATABASE_URL
npm run eval             # live Gemini accuracy on a labelled reply set (needs GEMINI_API_KEY and GEMINI_MODEL)
```

Tests cover every rule R1-R12, the validation gate, the outbound guard, the summary format, a 15-invitation end-to-end campaign,
prompt-injection and hostile-classifier safety, CSV and Excel parsing, the reference template, the database tick (run on PGlite, a
real in-process Postgres, using the same migration), idempotency and overlapping ticks.

## Deploy

1. Neon: create a project, set `DATABASE_URL`, run `npm run db:migrate`.
2. Google Cloud: enable the Gmail API, create an OAuth client (Desktop app), then `node scripts/get-refresh-token.mjs` with scopes
   `gmail.send` and `gmail.readonly` (the account owner approves). It saves the token to `.env.local` and never prints it.
3. Vercel: import the repo and set the variables above (secrets as sensitive). Redeploy after changing them.
4. Scheduler (needed so replies are answered by themselves): cron-job.org `POST /api/tick` every 1 minute with header
   `x-tick-secret`, and/or the GitHub Actions workflow `tick.yml` (every 5 minutes, repo secrets `APP_URL` and `TICK_SECRET`).
   See [docs/SCHEDULER.md](docs/SCHEDULER.md). Vercel Hobby cron is daily only.

## Demo script (about 5 minutes)

1. **The page.** Open the live URL. There is one screen: upload files or paste a link, and below it each creator as a wide row with
   where they are in the pipeline (contacted, replied, negotiating, decision) and a one-line reason.
2. **Bad roster.** Upload an invalid file (a missing creator email or an unknown creator ID). Show the clear error list and that
   nothing was sent.
3. **Real roster.** Upload `public/sample_roster.csv` edited with real addresses, or paste a public Google Sheets link. Show the
   invitations going out and the rows appearing as "Contacted".
4. **Play the creators.** Reply from the inboxes: ask for more than the maximum (expect a counter at the maximum), ask for
   exclusivity (expect a neutral holding reply and an `ESCALATION [INV-xxx]` email), say "stop emailing me" (expect silence).
5. **Watch it move.** Within about a minute the scheduler answers. The rows update by themselves; filter by Confirmed, Needs you,
   Declined or No response, and open "Emails" on a row to read the thread.
6. **The result.** When everything has ended, show the single `Creator outreach summary` email.
7. **Rules.** Point at the guardrail table above and the tests (`npm test`).

## Layout

```
app/                 Next.js app: dashboard (page.tsx) and API routes
components/          Dashboard and run view
lib/machine/         pure state machine (transition.ts, types.ts)
lib/classify/        Gemini classifier, verification, offline fallback
lib/mail/            MailProvider, Gmail, fake, the single send path, reply matching
lib/roster/          xlsx and CSV parsing, validation
lib/tick.ts          orchestration     lib/campaign.ts  in-memory campaign (test mode)
lib/db/              Drizzle schema and queries    drizzle/  generated migration
tests/               unit, integration and end-to-end tests
docs/                ASSUMPTIONS.md, SCHEDULER.md, MASTER_PROMPT.md
```

Decisions and assumptions the brief left open are in [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md).
