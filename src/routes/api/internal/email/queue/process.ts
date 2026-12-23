import { sendResendEmail } from "@/lib/resend.server";
import { createClient } from "@supabase/supabase-js";
import { createFileRoute } from "@tanstack/react-router";

/**
 * The Supabase client this route uses, on the default (untyped) schema. It
 * is deliberately not `SupabaseClient<Database>`: the queue lives in pgmq and
 * is reached through `read_email_batch` / `delete_email_message` RPCs that
 * the generated schema types do not describe.
 *
 * The wrapper exists so `EmailQueueClient` can be read off a non-generic
 * function. `ReturnType<typeof createClient>` would resolve the type
 * parameters to their constraints rather than their defaults, which is a
 * client that accepts nothing.
 */
function createEmailQueueClient(url: string, serviceRoleKey: string) {
  return createClient(url, serviceRoleKey);
}

type EmailQueueClient = ReturnType<typeof createEmailQueueClient>;

/**
 * One pgmq row as `read_email_batch` returns it. `message` is the JSON
 * payload the send route enqueued, so its fields are checked at the point of
 * use rather than declared here.
 */
type QueuedEmail = {
  msg_id: number;
  read_ct?: number | null;
  enqueued_at?: string | null;
  message: Record<string, unknown>;
};

const MAX_RETRIES = 5;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_SEND_DELAY_MS = 200;
const DEFAULT_AUTH_TTL_MINUTES = 15;
const DEFAULT_TRANSACTIONAL_TTL_MINUTES = 60;

// Check if an error is a rate-limit (429) response.
// Uses EmailAPIError.status when available (email-js >=0.x with structured errors),
// falls back to parsing the error message for older versions.
function isRateLimited(error: unknown): boolean {
  if (error && typeof error === "object" && "status" in error) {
    return (error as { status: number }).status === 429;
  }
  return error instanceof Error && error.message.includes("429");
}

// Check if an error is a forbidden (403) response. Retrying won't help.
// Move straight to DLQ.
function isForbidden(error: unknown): boolean {
  if (error && typeof error === "object" && "status" in error) {
    return (error as { status: number }).status === 403;
  }
  return error instanceof Error && error.message.includes("403");
}

// Extract Retry-After seconds from a structured EmailAPIError, or default to 60s.
function getRetryAfterSeconds(error: unknown): number {
  if (error && typeof error === "object" && "retryAfterSeconds" in error) {
    return (error as { retryAfterSeconds: number | null }).retryAfterSeconds ?? 60;
  }
  return 60;
}

async function isQueuedLicenseRevoked(
  supabase: EmailQueueClient,
  payload: QueuedEmail["message"],
): Promise<boolean> {
  // Existing jobs contain the checkout idempotency key and the rendered activation command.
  // Scope the lookup by subscription and environment so the license key stays out of the URL.
  const keyMatch =
    typeof payload.idempotency_key === "string"
      ? /^license-(?:(live|sandbox)-)?(sub_\w+)$/.exec(payload.idempotency_key)
      : null;
  const keyEnv = keyMatch?.[1];
  const subscriptionId = keyMatch?.[2];
  const activation =
    typeof payload.text === "string"
      ? /^satus activate (satus_(live|test)_[a-f0-9]{32})\r?$/m.exec(payload.text)
      : null;
  if (!activation) throw new Error("Queued license reference is missing or invalid");

  const [, queuedKey, keyMode] = activation;
  const licenseEnv = keyMode === "live" ? "live" : "sandbox";
  if (keyEnv && keyEnv !== licenseEnv) {
    throw new Error("Queued license environment mismatch");
  }
  const query = supabase
    .from("licenses")
    .select("license_key, revoked_at")
    .eq("environment", licenseEnv);

  // The internal send route also accepts custom idempotency keys. Narrow those
  // lookups by the key's last four characters and match the complete key locally.
  if (!subscriptionId) {
    const { data: candidates, error } = await query.like("license_key", `%${queuedKey.slice(-4)}`);
    const license = candidates?.find((candidate) => candidate.license_key === queuedKey);
    if (error || !license) throw new Error("Could not read the queued license");
    return Boolean(license.revoked_at);
  }

  const { data: license, error } = await query
    .eq("stripe_subscription_id", subscriptionId)
    .single();
  // Keep lookup errors in the normal retry path, including database 403s and 429s.
  if (error || !license) throw new Error("Could not read the queued license");
  if (license.revoked_at) return true;
  if (license.license_key !== queuedKey) throw new Error("Queued license key no longer matches");
  return false;
}

async function moveToDlq(
  supabase: EmailQueueClient,
  queue: string,
  msg: { msg_id: number; message: Record<string, unknown> },
  reason: string,
): Promise<void> {
  const payload = msg.message;
  await supabase.from("email_send_log").insert({
    message_id: payload.message_id,
    template_name: (payload.label || queue) as string,
    recipient_email: payload.to,
    status: "dlq",
    error_message: reason,
  });
  const { error } = await supabase.rpc("move_to_dlq", {
    source_queue: queue,
    dlq_name: `${queue}_dlq`,
    message_id: msg.msg_id,
    payload,
  });
  if (error) {
    console.error("Failed to move message to DLQ", { queue, msg_id: msg.msg_id, reason, error });
  }
}

export const Route = createFileRoute("/api/internal/email/queue/process")({
  server: {
    handlers: {
      GET: async ({ request }) => handleQueueProcess(request),
      POST: async ({ request }) => handleQueueProcess(request),
    },
  },
});

async function handleQueueProcess(request: Request) {
  const resendKey = process.env.RESEND_API_KEY;
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const cronSecret = process.env.CRON_SECRET;

  if (!resendKey || !supabaseUrl || !supabaseServiceKey) {
    console.error("Missing required environment variables");
    return Response.json({ error: "Server configuration error" }, { status: 500 });
  }

  // Verify the caller is authorized.
  // Vercel Cron calls via GET and sends `Authorization: Bearer <CRON_SECRET>`.
  // Internal pg_cron callers use POST and send `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>`.
  const authHeader = request.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const token = authHeader.slice("Bearer ".length).trim();
  const isCron = cronSecret && token === cronSecret;
  const isServiceRole = token === supabaseServiceKey;

  if (!isCron && !isServiceRole) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const supabase = createEmailQueueClient(supabaseUrl, supabaseServiceKey);

  // 1. Check rate-limit cooldown and read queue config
  const { data: state } = await supabase
    .from("email_send_state")
    .select(
      "retry_after_until, batch_size, send_delay_ms, auth_email_ttl_minutes, transactional_email_ttl_minutes",
    )
    .single();

  if (state?.retry_after_until && new Date(state.retry_after_until) > new Date()) {
    return Response.json({ skipped: true, reason: "rate_limited" });
  }

  const batchSize = state?.batch_size ?? DEFAULT_BATCH_SIZE;
  const sendDelayMs = state?.send_delay_ms ?? DEFAULT_SEND_DELAY_MS;
  const ttlMinutes: Record<string, number> = {
    auth_emails: state?.auth_email_ttl_minutes ?? DEFAULT_AUTH_TTL_MINUTES,
    transactional_emails:
      state?.transactional_email_ttl_minutes ?? DEFAULT_TRANSACTIONAL_TTL_MINUTES,
  };

  let totalProcessed = 0;

  // 2. Process auth_emails first (priority), then transactional_emails
  for (const queue of ["auth_emails", "transactional_emails"]) {
    const { data: messages, error: readError } = await supabase.rpc("read_email_batch", {
      queue_name: queue,
      batch_size: batchSize,
      vt: 30,
    });

    if (readError) {
      console.error("Failed to read email batch", { queue, error: readError });
      continue;
    }

    if (!messages?.length) continue;

    // Retry budget is based on real send failures, not pgmq read_ct.
    const messageIds = Array.from(
      new Set(
        messages
          .map((msg: QueuedEmail) =>
            msg?.message?.message_id && typeof msg.message.message_id === "string"
              ? msg.message.message_id
              : null,
          )
          .filter((id: string | null): id is string => Boolean(id)),
      ),
    );
    const failedAttemptsByMessageId = new Map<string, number>();
    if (messageIds.length > 0) {
      const { data: failedRows, error: failedRowsError } = await supabase
        .from("email_send_log")
        .select("message_id")
        .in("message_id", messageIds)
        .eq("status", "failed");

      if (failedRowsError) {
        console.error("Failed to load failed-attempt counters", {
          queue,
          error: failedRowsError,
        });
      } else {
        for (const row of failedRows ?? []) {
          const messageId = row?.message_id;
          if (typeof messageId !== "string" || !messageId) continue;
          failedAttemptsByMessageId.set(
            messageId,
            (failedAttemptsByMessageId.get(messageId) ?? 0) + 1,
          );
        }
      }
    }

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      const payload = msg.message;
      const failedAttempts =
        payload?.message_id && typeof payload.message_id === "string"
          ? (failedAttemptsByMessageId.get(payload.message_id) ?? 0)
          : (msg.read_ct ?? 0);

      // Drop expired messages (TTL exceeded).
      // Prefer payload.queued_at when present; fall back to PGMQ's enqueued_at
      // which is always set by the queue.
      const queuedAt = payload.queued_at ?? msg.enqueued_at;
      if (queuedAt) {
        const ageMs = Date.now() - new Date(queuedAt).getTime();
        const maxAgeMs = ttlMinutes[queue] * 60 * 1000;
        if (ageMs > maxAgeMs) {
          console.warn("Email expired (TTL exceeded)", {
            queue,
            msg_id: msg.msg_id,
            queued_at: queuedAt,
            ttl_minutes: ttlMinutes[queue],
          });
          await moveToDlq(supabase, queue, msg, `TTL exceeded (${ttlMinutes[queue]} minutes)`);
          continue;
        }
      }

      // Move to DLQ if max failed send attempts reached.
      if (failedAttempts >= MAX_RETRIES) {
        await moveToDlq(
          supabase,
          queue,
          msg,
          `Max retries (${MAX_RETRIES}) exceeded (attempted ${failedAttempts} times)`,
        );
        continue;
      }

      const payloadMessageId =
        typeof payload.message_id === "string" && payload.message_id ? payload.message_id : null;
      const payloadIdempotencyKey =
        typeof payload.idempotency_key === "string" && payload.idempotency_key
          ? payload.idempotency_key
          : null;

      try {
        // Guard: skip if another worker already sent this message or idempotency key
        // (VT expired race or DLQ replay). Fail closed on lookup errors so we retry
        // rather than double-sending.
        let alreadySent: { id: unknown } | null = null;
        if (payloadMessageId) {
          const { data, error: alreadySentError } = await supabase
            .from("email_send_log")
            .select("id")
            .eq("message_id", payloadMessageId)
            .eq("status", "sent")
            .maybeSingle();
          if (alreadySentError) {
            throw new Error("Could not verify prior message send status");
          }
          alreadySent = data;
        }

        if (!alreadySent && payloadIdempotencyKey && payloadIdempotencyKey !== payloadMessageId) {
          const { data, error: alreadySentByKeyError } = await supabase
            .from("email_send_log")
            .select("id")
            .eq("idempotency_key", payloadIdempotencyKey)
            .eq("status", "sent")
            .maybeSingle();
          if (alreadySentByKeyError) {
            throw new Error("Could not verify prior idempotency key send status");
          }
          alreadySent = data;
        }

        if (alreadySent) {
          console.warn("Skipping duplicate send (already sent)", {
            queue,
            msg_id: msg.msg_id,
            message_id: payload.message_id,
            idempotency_key: payloadIdempotencyKey,
          });
          const { error: dupDelError } = await supabase.rpc("delete_email", {
            queue_name: queue,
            message_id: msg.msg_id,
          });
          if (dupDelError) {
            console.error("Failed to delete duplicate message from queue", {
              queue,
              msg_id: msg.msg_id,
              error: dupDelError,
            });
          }
          continue;
        }

        // RFC 8058 one-click unsubscribe headers. Our /email/unsubscribe
        // route handles both GET (link) and POST (one-click).
        const siteUrl = process.env.PUBLIC_SITE_URL ?? "https://satus.sh";
        const unsubscribeHeaders: Record<string, string> = payload.unsubscribe_token
          ? {
              "List-Unsubscribe": `<${siteUrl}/email/unsubscribe?token=${payload.unsubscribe_token}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            }
          : {};

        const revoked =
          queue === "transactional_emails" &&
          payload.label === "license-delivery" &&
          (await isQueuedLicenseRevoked(supabase, payload));

        if (!revoked) {
          await sendResendEmail({
            to: payload.to,
            from: payload.from,
            subject: payload.subject,
            html: payload.html,
            text: payload.text,
            headers: unsubscribeHeaders,
            idempotencyKey: payloadIdempotencyKey || payloadMessageId || undefined,
          });
        }

        const { error: logError } = await supabase.from("email_send_log").insert({
          message_id: payload.message_id,
          template_name: payload.label || queue,
          recipient_email: payload.to,
          status: revoked ? "suppressed" : "sent",
          ...(!revoked && payloadIdempotencyKey ? { idempotency_key: payloadIdempotencyKey } : {}),
          ...(revoked ? { error_message: "License revoked before dispatch" } : {}),
        });
        if (revoked && logError) throw new Error("Could not log revoked license delivery");
        if (!revoked && logError && (logError as { code?: string }).code !== "23505") {
          console.error("Failed to log sent email", {
            queue,
            msg_id: msg.msg_id,
            message_id: payload.message_id,
            error: logError,
          });
        }

        if (revoked) {
          console.warn("Skipping revoked license delivery", {
            queue,
            msg_id: msg.msg_id,
            message_id: payload.message_id,
          });
        }

        // Delete from queue
        const { error: delError } = await supabase.rpc("delete_email", {
          queue_name: queue,
          message_id: msg.msg_id,
        });
        if (delError) {
          console.error(
            revoked
              ? "Failed to delete revoked license email from queue"
              : "Failed to delete sent message from queue",
            {
              queue,
              msg_id: msg.msg_id,
              error: delError,
            },
          );
        }
        if (!revoked) totalProcessed++;
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        console.error("Email send failed", {
          queue,
          msg_id: msg.msg_id,
          read_ct: msg.read_ct,
          failed_attempts: failedAttempts,
          error: errorMsg,
        });

        if (isRateLimited(error)) {
          await supabase.from("email_send_log").insert({
            message_id: payload.message_id,
            template_name: payload.label || queue,
            recipient_email: payload.to,
            status: "failed",
            error_message: errorMsg.slice(0, 1000),
          });

          const retryAfterSecs = getRetryAfterSeconds(error);
          await supabase
            .from("email_send_state")
            .update({
              retry_after_until: new Date(Date.now() + retryAfterSecs * 1000).toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq("id", 1);

          // Stop processing—remaining messages stay in queue (VT expires, retried next cycle)
          return Response.json({ processed: totalProcessed, stopped: "rate_limited" });
        }

        // 403s are permanent configuration or authorization failures for this
        // message, so move straight to DLQ and stop processing the rest of the batch.
        if (isForbidden(error)) {
          await moveToDlq(supabase, queue, msg, errorMsg.slice(0, 1000));
          return Response.json({ processed: totalProcessed, stopped: "forbidden" });
        }

        // Log non-429 failures to track real retry attempts.
        await supabase.from("email_send_log").insert({
          message_id: payload.message_id,
          template_name: payload.label || queue,
          recipient_email: payload.to,
          status: "failed",
          error_message: errorMsg.slice(0, 1000),
        });
        if (payload?.message_id && typeof payload.message_id === "string") {
          failedAttemptsByMessageId.set(payload.message_id, failedAttempts + 1);
        }

        // Non-429 errors: message stays invisible until VT expires, then retried
      }

      // Small delay between sends to smooth bursts
      if (i < messages.length - 1) {
        await new Promise((r) => setTimeout(r, sendDelayMs));
      }
    }
  }

  return Response.json({ processed: totalProcessed });
}
