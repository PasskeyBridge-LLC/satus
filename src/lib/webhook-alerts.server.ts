/**
 * Stripe webhook failure alerting.
 *
 * Purpose: ops gets one email when a webhook event fails to process, so we
 * intervene before Stripe gives up retrying (~3 days) and license state
 * drifts. Without this, a silently broken webhook = a paying customer who
 * never gets their license = refund + churn.
 *
 * Delivery: posts directly to the Resend API. Avoids the project's queued
 * email infra on purpose — ops alerts must not sit in a queue that depends
 * on the same Postgres/cron path that may be the thing breaking.
 *
 * Dedup: every Stripe webhook delivery carries the same `event.id` across
 * its retry attempts. We INSERT that id into `public.webhook_alerts_sent`
 * with the id as PRIMARY KEY; on conflict we skip sending. If Resend
 * returns non-2xx or throws after we claim the key, we delete that row so
 * Stripe's next retry can still alert ops. Result:
 *   - one failing event => one email, regardless of how many times Stripe
 *     retries it,
 *   - N distinct failing events => N emails (you want to see the scope),
 *   - a 30-day prune keeps the table tiny.
 *
 * The synthesized per-day key (used when there is no event id) is retained
 * for any future caller that needs it, but the payments webhook no longer
 * has a pre-verification failure to report: the environment is resolved
 * from the signature, so a misconfigured endpoint URL costs nothing and is
 * a log line rather than an alert. Every alert this module now sends is for
 * a real event that failed *after* verification, which means every one of
 * them carries an id and cannot be provoked by an unauthenticated caller.
 *
 * Never throws. Alerting that breaks the webhook response defeats the
 * point — Stripe must still see our 500 so it retries.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";

const RESEND_API_URL = "https://api.resend.com";

/**
 * Visible "From:" address. `mail.satus.sh` is verified in our Resend
 * account. Override with ALERTS_FROM_EMAIL if the sender identity changes.
 */
const FROM = process.env.ALERTS_FROM_EMAIL ?? "satus alerts <alerts@mail.satus.sh>";

/** Where the alert lands. Defaults to the founder-facing support inbox. */
const TO = process.env.ALERTS_TO_EMAIL ?? "support@satus.sh";

export interface WebhookFailureArgs {
  /**
   * Stripe event id (`evt_...`). Pass null for pre-verify failures (env
   * query invalid, etc.) — a synthetic per-day key will be used instead.
   */
  eventId: string | null;
  /** Stripe event type, or a short label for pre-verify cases. */
  eventType: string;
  /** 'sandbox' | 'live' so we can tell test noise from real revenue at a glance. */
  environment: "sandbox" | "live" | "unknown";
  /** The thrown error (or any value caught). Strings are coerced safely. */
  error: unknown;
}

type ClaimResult = "claimed" | "duplicate" | "db_error";

/**
 * Best-effort: try to claim the dedup row. Returns "claimed" if this caller
 * inserted the row, "duplicate" if another retry already did, or "db_error"
 * if the DB failed (so we degrade to "alert anyway" rather than "stay silent").
 */
async function claimDedupKey(args: {
  eventId: string;
  eventType: string;
  environment: string;
  errorMessage: string;
}): Promise<ClaimResult> {
  try {
    const { error } = await supabaseAdmin.from("webhook_alerts_sent").insert({
      event_id: args.eventId,
      event_type: args.eventType,
      environment: args.environment,
      error_message: args.errorMessage,
    });

    if (!error) return "claimed";

    // 23505 = unique_violation = a previous attempt already inserted.
    // Anything else is unexpected; log it and fall through to "alert
    // anyway" so we don't silently lose the signal.
    const code = (error as { code?: string }).code;
    if (code === "23505") return "duplicate";

    console.error("[webhook-alerts] dedup insert failed, will alert anyway", error);
    return "db_error";
  } catch (err) {
    console.error("[webhook-alerts] dedup threw, will alert anyway", err);
    return "db_error";
  }
}

/**
 * Best-effort: release a claimed dedup row when Resend delivery fails so
 * Stripe's next retry can alert ops. Never throws.
 */
async function releaseDedupKey(eventId: string): Promise<void> {
  try {
    const { error } = await supabaseAdmin
      .from("webhook_alerts_sent")
      .delete()
      .eq("event_id", eventId);

    if (error) {
      console.error("[webhook-alerts] dedup release failed", error);
    }
  } catch (err) {
    console.error("[webhook-alerts] dedup release threw", err);
  }
}

function toMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function toStack(err: unknown): string | null {
  if (err instanceof Error && err.stack) return err.stack;
  return null;
}

/**
 * Compose the alert email body. Plain text on purpose — ops email reads
 * better in any client, doesn't trigger HTML-render quirks in alert
 * forwarders, and survives copy/paste into a ticket.
 */
function renderEmail(args: WebhookFailureArgs & { dedupKey: string }) {
  const subject = `[satus][${args.environment}] Stripe webhook failed: ${args.eventType}`;
  const message = toMessage(args.error);
  const stack = toStack(args.error);

  const lines = [
    `Stripe webhook handler returned an error.`,
    ``,
    `event id     : ${args.eventId ?? "(pre-verify, none)"}`,
    `event type   : ${args.eventType}`,
    `environment  : ${args.environment}`,
    `dedup key    : ${args.dedupKey}`,
    `occurred at  : ${new Date().toISOString()}`,
    ``,
    `error message:`,
    message,
    ``,
  ];
  if (stack) {
    lines.push("stack trace:", stack, "");
  }
  lines.push(
    `What to check:`,
    `  - Stripe dashboard -> Developers -> Events -> ${args.eventId ?? "(n/a)"}`,
    `  - public.licenses for the affected subscription`,
    `  - Recent migrations / deploys that might have broken the handler`,
    ``,
    `Stripe will keep retrying 5xx responses for up to 3 days. A retry-storm`,
    `for this same event will NOT trigger a second email — dedup key above`,
    `was claimed in public.webhook_alerts_sent.`,
  );
  return { subject, text: lines.join("\n") };
}

/**
 * Send the alert. All failure paths are caught and logged; this function
 * resolves to void no matter what — the caller (a webhook handler) needs
 * to keep its own response code intact so Stripe retries correctly.
 */
export async function notifyWebhookFailure(args: WebhookFailureArgs): Promise<void> {
  let claimedDedupKey: string | null = null;
  try {
    const resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) {
      console.error("[webhook-alerts] missing RESEND_API_KEY; skipping alert");
      return;
    }

    // Pre-verify failures (no event id) collapse to one alert per env per
    // UTC day. Real Stripe events use evt_... directly.
    const dedupKey =
      args.eventId ??
      `prelim-${args.environment}-${args.eventType}-${new Date().toISOString().slice(0, 10)}`;

    const errorMessage = toMessage(args.error).slice(0, 1900);

    const claim = await claimDedupKey({
      eventId: dedupKey,
      eventType: args.eventType,
      environment: args.environment,
      errorMessage,
    });
    if (claim === "duplicate") return; // already alerted on this event
    if (claim === "claimed") {
      claimedDedupKey = dedupKey;
    }

    const { subject, text } = renderEmail({ ...args, dedupKey });

    const res = await fetch(`${RESEND_API_URL}/emails`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${resendKey}`,
      },
      body: JSON.stringify({
        from: FROM,
        to: [TO],
        subject,
        text,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("[webhook-alerts] resend non-2xx", res.status, body.slice(0, 500));
      if (claimedDedupKey) {
        await releaseDedupKey(claimedDedupKey);
        claimedDedupKey = null;
      }
    }
  } catch (err) {
    // Never let alerting throw into the webhook response path.
    console.error("[webhook-alerts] unexpected failure", err);
    if (claimedDedupKey) {
      await releaseDedupKey(claimedDedupKey);
    }
  }
}
