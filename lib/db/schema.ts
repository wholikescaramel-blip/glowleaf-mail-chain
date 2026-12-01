import { boolean, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp } from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const runs = pgTable("runs", {
  id: text("id").primaryKey(),
  createdAt: ts("created_at").notNull(),
  deadlineAt: ts("deadline_at").notNull(),
  /** RUNNING until the summary is sent, then COMPLETE. */
  status: text("status").notNull(),
  summarySentAt: ts("summary_sent_at"),
  sourceFileName: text("source_file_name"),
});

export const invitations = pgTable(
  "invitations",
  {
    runId: text("run_id").notNull().references(() => runs.id),
    id: text("id").notNull(), // e.g. INV-001
    position: integer("position").notNull(), // roster order, for the summary
    creatorId: text("creator_id").notNull(),
    creatorName: text("creator_name").notNull(),
    creatorEmail: text("creator_email").notNull(),
    niche: text("niche").notNull(),
    campaign: text("campaign").notNull(),
    product: text("product").notNull(),
    deliverables: text("deliverables").notNull(),
    postingDeadline: text("posting_deadline").notNull(),
    managerEmail: text("manager_email").notNull(),
    standardFee: integer("standard_fee").notNull(),
    maxFee: integer("max_fee").notNull(),
    state: text("state").notNull(),
    agreedFee: integer("agreed_fee"),
    offeredFee: integer("offered_fee").notNull(),
    lastStatedFee: integer("last_stated_fee"),
    // "once" rules live in data, not in prompts
    counterUsed: boolean("counter_used").notNull().default(false),
    clarifyUsed: boolean("clarify_used").notNull().default(false),
    reminderSent: boolean("reminder_sent").notNull().default(false),
    doNotContact: boolean("do_not_contact").notNull().default(false),
    escalationSent: boolean("escalation_sent").notNull().default(false),
    closingSent: boolean("closing_sent").notNull().default(false),
    hasReplied: boolean("has_replied").notNull().default(false),
    creativeAsk: boolean("creative_ask").notNull().default(false),
    inviteSent: boolean("invite_sent").notNull().default(false),
    gmailThreadId: text("gmail_thread_id"),
    escalationReason: text("escalation_reason"),
    lastOutboundAt: ts("last_outbound_at"),
  },
  (t) => [primaryKey({ columns: [t.runId, t.id] }), index("invitations_run_idx").on(t.runId)],
);

export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    runId: text("run_id").notNull(),
    invitationId: text("invitation_id").notNull(),
    direction: text("direction").notNull(), // IN | OUT
    /** UNIQUE: makes reply handling idempotent. */
    providerMessageId: text("provider_message_id").notNull().unique(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    classifierJson: jsonb("classifier_json"),
    createdAt: ts("created_at").notNull(),
    // inbound processing state: unprocessed rows are retried with backoff
    processedAt: ts("processed_at"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at"),
  },
  (t) => [index("messages_inv_idx").on(t.runId, t.invitationId)],
);

export const events = pgTable(
  "events",
  {
    id: serial("id").primaryKey(),
    runId: text("run_id").notNull(),
    invitationId: text("invitation_id"),
    type: text("type").notNull(),
    detail: jsonb("detail").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("events_run_idx").on(t.runId)],
);
