import { FakeMailProvider } from "./fake";
import { createGmailProvider } from "./gmail";
import type { MailProvider } from "./MailProvider";

let fake: FakeMailProvider | undefined;

/** MAIL_MODE=gmail uses the real account; anything else (default) is the in-memory fake. */
export function getMailProvider(env: Record<string, string | undefined> = process.env): MailProvider {
  if (env.MAIL_MODE === "gmail") return createGmailProvider(env);
  return (fake ??= new FakeMailProvider());
}
