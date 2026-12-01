// Shared core for the test-mode endpoint: validate first, send nothing on failure, otherwise run the campaign.
import { runCampaign, type CampaignResult, type Classify, type ReplyInput } from "./campaign";
import { FakeMailProvider } from "./mail/fake";
import { sendEmail } from "./mail/send";
import type { ExclusivityPolicy } from "./machine/types";
import type { RawRoster } from "./roster/parse";
import { validateRoster, type ValidationError } from "./roster/validate";
import { validationRejection } from "./templates";
import type { TimingConfig } from "./timing";

export type RunOutcome =
  | ({ ok: true } & CampaignResult)
  | { ok: false; errors: ValidationError[]; emails: []; rejectionEmail: { to: string; subject: string; body: string } | null };

export async function runFromRoster(args: {
  roster: RawRoster;
  replies?: ReplyInput[];
  classify: Classify;
  timing: TimingConfig;
  fileName?: string | null;
  exclusivityPolicy?: ExclusivityPolicy;
}): Promise<RunOutcome> {
  const v = validateRoster(args.roster);
  if (!v.ok) {
    // Nothing goes to any creator. The manager is told what is wrong, if a valid address exists.
    let rejectionEmail: { to: string; subject: string; body: string } | null = null;
    if (v.managerEmail) {
      const m = validationRejection(args.fileName ?? null, v.errors);
      const provider = new FakeMailProvider(); // test mode: record, don't deliver
      try {
        await sendEmail({ provider, kind: "rejection", invitation: null, to: v.managerEmail, subject: m.subject, body: m.body });
        rejectionEmail = { to: v.managerEmail, subject: m.subject, body: m.body };
      } catch {
        rejectionEmail = null;
      }
    }
    return { ok: false, errors: v.errors, emails: [], rejectionEmail };
  }
  const result = await runCampaign({ invitations: v.invitations, replies: args.replies, classify: args.classify, timing: args.timing, exclusivityPolicy: args.exclusivityPolicy });
  return { ok: true, ...result };
}
