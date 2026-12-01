# Triggering the tick

`POST /api/tick` is what notices new replies, sends follow-ups and sends the summary. It is idempotent and time-based,
so it is safe to call from several schedulers at once. Replies are answered on the next tick.

| Trigger | Interval | Setup |
|---|---|---|
| GitHub Actions (`.github/workflows/tick.yml`) | every 5 min (best effort, can be delayed) | repo secrets `APP_URL`, `TICK_SECRET` |
| **cron-job.org (optional, faster)** | **every 1 min** | below |
| Upload | immediately | `POST /api/upload` sends the invitations right away |

## cron-job.org (faster replies)

Free, no card. With a 1-minute interval a creator's reply is answered about a minute after it lands in Gmail.

1. Create an account at cron-job.org and choose **Create cronjob**.
2. **URL:** `https://<your-app>.vercel.app/api/tick`
3. **Execution schedule:** every 1 minute.
4. **Advanced > Request method:** `POST`.
5. **Advanced > Headers:** add `x-tick-secret` with the same value as the `TICK_SECRET` env var in Vercel.
6. **Request timeout:** 30 seconds. Save.

Keep the GitHub Actions workflow as a backup. Overlapping calls are harmless: invitation rows are locked
(`FOR UPDATE SKIP LOCKED`), inbound mail is deduped by `provider_message_id`, and the summary is claimed once.
