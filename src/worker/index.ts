/**
 * Notesanity backend.
 *
 * Sign-in is handled by Fling's built-in Google auth. Domain restriction and
 * roles are enforced per-request in lib/session.ts, which also bootstraps the
 * org from the first account to sign in.
 *
 * Note: Google Classroom import and DOCX/PPTX conversion happen entirely in the
 * browser using the teacher's own OAuth token, so this Worker never holds Google
 * API credentials.
 */

import { app, auth, cron, db } from "./platform";

import "./schema";
import "./routes/auth";
import "./routes/parents";
import "./routes/me";
import "./routes/classes";
import "./routes/notebooks";
import "./routes/work";
import "./routes/assignments";
import "./routes/family";
import "./routes/admin";
import "./routes/org-admin";
import "./routes/page-library";
import "./routes/templates";
import "./routes/comment-bank";
import "./routes/billing";
import "./routes/billing-webhooks";
import "./routes/status";
import "./routes/contact";
import "./routes/ai";
import "./routes/live";
import "./routes/shares";
import "./routes/sso";
import "./routes/district";
import { drainMailQueue } from "./lib/mailqueue";
import { purgeExpired, purgeOldRecords } from "./lib/trash";
import { purgeOldDesigns } from "./routes/ai";

/**
 * Queued mail goes out a few at a time, every minute.
 *
 * Sign-in links are sent immediately rather than queued, because someone is
 * waiting on them; this drains the invitations, which are not urgent but are
 * numerous. The old two-per-minute trickle existed to fit under a platform
 * ceiling that no longer applies.
 */
cron("drain-mail-queue", "* * * * *", async () => {
  const { sent, failed } = await drainMailQueue();
  return { sent, failed };
});

/**
 * Erase what a superadmin deleted more than 30 days ago. The trigger fires
 * every minute; this only works once an hour, and each item is idempotent, so
 * a run that dies halfway just finishes on the next one.
 */
cron("purge-trash", "* * * * *", async () => {
  if (new Date().getUTCMinutes() !== 17) return { skipped: true };
  return { purged: await purgeExpired() };
});

/** Mail, failure and contact records, each cleared on the schedule the privacy page gives. */
cron("purge-records", "* * * * *", async () => {
  if (new Date().getUTCMinutes() !== 29) return { skipped: true };
  return { purged: await purgeOldRecords() };
});

/** AI page designs are scratch work, kept a week for refining and then dropped. Same hourly slot. */
cron("purge-ai-designs", "* * * * *", async () => {
  if (new Date().getUTCMinutes() !== 17) return { skipped: true };
  return { purged: await purgeOldDesigns() };
});

/**
 * Sign-in links that were never used are dropped a day after they expired —
 * with them goes any password a sign-up was holding for confirmation. Expired
 * sessions go too; they were only ever pruned when someone presented one.
 */
cron("purge-auth", "* * * * *", async () => {
  if (new Date().getUTCMinutes() !== 23) return { skipped: true };
  const dayAgo = new Date(Date.now() - 86400_000).toISOString();
  const [tokens, sessions] = await db.batch([
    db.prepare(`DELETE FROM auth_tokens WHERE expires_at < ?`).bind(dayAgo),
    db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).bind(new Date().toISOString()),
  ]);
  return { tokens: tokens.meta?.changes ?? 0, sessions: sessions.meta?.changes ?? 0 };
});

auth.allow();

app.get("/api/health", (c) => c.json({ ok: true, service: "notesanity" }));
