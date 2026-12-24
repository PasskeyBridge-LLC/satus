/**
 * In-process transactional email enqueueing.
 *
 * Shared by server-side callers (Stripe payments webhook) and the internal
 * HTTP route (`/api/internal/email/transactional/send`). Calling this module
 * directly from server routes avoids HTTP self-fetches and ensures
 * `SUPABASE_SERVICE_ROLE_KEY` is never sent over the network.
 */

import * as React from "react";
import { render } from "@react-email/components";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { TEMPLATES, type TemplateData } from "@/lib/email-templates/registry";

const SITE_NAME = "satus";
// SENDER_DOMAIN is the sender subdomain FQDN verified in our Resend account.
// NEVER use the root domain.
const SENDER_DOMAIN = "mail.satus.sh";
// FROM_DOMAIN is the domain shown in the From: header. Must be (a subdomain
// of) a Resend-verified domain or sends are rejected.
const FROM_DOMAIN = "mail.satus.sh";

function redactEmail(email: string | null | undefined): string {
  if (!email) return "***";
  const [localPart, domain] = email.split("@");
  if (!localPart || !domain) return "***";
  return `${localPart[0]}***@${domain}`;
}

// Generate a cryptographically random 32-byte hex token.
function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface EnqueueTransactionalEmailInput {
  templateName: string;
  recipientEmail?: string;
  idempotencyKey?: string;
  templateData?: TemplateData;
}

export type EnqueueTransactionalEmailResult =
  | {
      ok: true;
      status: "queued" | "already_queued";
      messageId: string;
    }
  | {
      ok: false;
      status: "suppressed";
      reason: "email_suppressed";
      suppressionReason: string;
      messageId: string;
    }
  | {
      ok: false;
      status: "invalid";
      httpStatus: 400 | 404;
      error: string;
    }
  | {
      ok: false;
      status: "error";
      error: string;
    };

export async function enqueueTransactionalEmail(
  input: EnqueueTransactionalEmailInput,
): Promise<EnqueueTransactionalEmailResult> {
  const templateName = input.templateName;
  if (!templateName) {
    return {
      ok: false,
      status: "invalid",
      httpStatus: 400,
      error: "templateName is required",
    };
  }

  // 1. Look up template from registry (early—needed to resolve recipient).
  const template = TEMPLATES[templateName];
  if (!template) {
    console.error("Template not found in registry", { templateName });
    return {
      ok: false,
      status: "invalid",
      httpStatus: 404,
      error: `Template '${templateName}' not found. Available: ${Object.keys(TEMPLATES).join(", ")}`,
    };
  }

  // Resolve effective recipient: template-level `to` takes precedence over
  // the caller-provided recipientEmail.
  const effectiveRecipient = template.to || input.recipientEmail;
  if (!effectiveRecipient) {
    return {
      ok: false,
      status: "invalid",
      httpStatus: 400,
      error: "recipientEmail is required (unless the template defines a fixed recipient)",
    };
  }

  const messageId = crypto.randomUUID();
  const explicitIdempotencyKey = input.idempotencyKey?.trim() || null;
  const idempotencyKey = explicitIdempotencyKey || messageId;
  const templateData: TemplateData = input.templateData ?? {};
  const normalizedEmail = effectiveRecipient.toLowerCase();

  // 1b. Check durable intent before suppression/rendering so replays of an
  // already-queued or sent email short-circuit cleanly. Fail closed on DB
  // errors so callers retry rather than bypassing deduplication.
  if (explicitIdempotencyKey) {
    const { data: existingIntents, error: intentError } = await supabaseAdmin
      .from("email_send_log")
      .select("message_id, status")
      .eq("idempotency_key", explicitIdempotencyKey)
      .in("status", ["pending", "sent"])
      .limit(1);

    if (intentError) {
      console.error("Email delivery intent check failed—refusing to enqueue", {
        error: intentError,
        templateName,
        recipient_redacted: redactEmail(effectiveRecipient),
      });
      return {
        ok: false,
        status: "error",
        error: "Failed to verify email delivery intent",
      };
    }

    const existingIntent = existingIntents?.[0];
    if (existingIntent) {
      console.log("Transactional email already enqueued or sent; skipping duplicate", {
        templateName,
        status: existingIntent.status,
        recipient_redacted: redactEmail(effectiveRecipient),
      });
      return {
        ok: true,
        status: "already_queued",
        messageId: existingIntent.message_id ?? messageId,
      };
    }
  }

  // 2. Check suppression list (fail-closed: if we can't verify, don't send).
  const { data: suppressed, error: suppressionError } = await supabaseAdmin
    .from("suppressed_emails")
    .select("id, reason")
    .eq("email", normalizedEmail)
    .maybeSingle();

  if (suppressionError) {
    console.error("Suppression check failed—refusing to send", {
      error: suppressionError,
      recipient_redacted: redactEmail(effectiveRecipient),
    });
    return {
      ok: false,
      status: "error",
      error: "Failed to verify suppression status",
    };
  }

  // Bounce/complaint suppressions block every send: the mailbox is
  // unreachable or the recipient reported us. An 'unsubscribe' is a
  // marketing opt-out — transactional templates (license keys,
  // billing lifecycle) are still delivered, since a customer who
  // unsubscribed and later paid must still receive the key they
  // bought. Templates without an explicit category count as
  // marketing, so only a deliberate opt-in bypasses an unsubscribe.
  const suppressionBlocks =
    suppressed != null &&
    !(suppressed.reason === "unsubscribe" && template.category === "transactional");

  if (suppressionBlocks) {
    await supabaseAdmin.from("email_send_log").insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: "suppressed",
    });

    console.log("Email suppressed", {
      templateName,
      recipient_redacted: redactEmail(effectiveRecipient),
    });
    return {
      ok: false,
      status: "suppressed",
      reason: "email_suppressed",
      suppressionReason: suppressed.reason,
      messageId,
    };
  }

  // 3. Get or create unsubscribe token (one token per email address).
  // Null means "send without a List-Unsubscribe header" — the one
  // legitimate case is a transactional send to an address that
  // already unsubscribed (token burned, marketing opt-out recorded).
  let unsubscribeToken: string | null;

  const { data: existingToken, error: tokenLookupError } = await supabaseAdmin
    .from("email_unsubscribe_tokens")
    .select("token, used_at")
    .eq("email", normalizedEmail)
    .maybeSingle();

  if (tokenLookupError) {
    console.error("Token lookup failed", {
      error: tokenLookupError,
      email_redacted: redactEmail(normalizedEmail),
    });
    await supabaseAdmin.from("email_send_log").insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: "failed",
      error_message: "Failed to look up unsubscribe token",
    });
    return { ok: false, status: "error", error: "Failed to prepare email" };
  }

  if (existingToken && !existingToken.used_at) {
    unsubscribeToken = existingToken.token;
  } else if (!existingToken) {
    unsubscribeToken = generateToken();
    const { error: tokenError } = await supabaseAdmin
      .from("email_unsubscribe_tokens")
      .upsert(
        { token: unsubscribeToken, email: normalizedEmail },
        { onConflict: "email", ignoreDuplicates: true },
      );

    if (tokenError) {
      console.error("Failed to create unsubscribe token", { error: tokenError });
      await supabaseAdmin.from("email_send_log").insert({
        message_id: messageId,
        template_name: templateName,
        recipient_email: effectiveRecipient,
        status: "failed",
        error_message: "Failed to create unsubscribe token",
      });
      return { ok: false, status: "error", error: "Failed to prepare email" };
    }

    // If another request raced us, our upsert was silently ignored.
    // Re-read to get the actual stored token.
    const { data: storedToken, error: reReadError } = await supabaseAdmin
      .from("email_unsubscribe_tokens")
      .select("token")
      .eq("email", normalizedEmail)
      .maybeSingle();

    if (reReadError || !storedToken) {
      console.error("Failed to read back unsubscribe token after upsert", {
        error: reReadError,
        email_redacted: redactEmail(normalizedEmail),
      });
      await supabaseAdmin.from("email_send_log").insert({
        message_id: messageId,
        template_name: templateName,
        recipient_email: effectiveRecipient,
        status: "failed",
        error_message: "Failed to confirm unsubscribe token storage",
      });
      return { ok: false, status: "error", error: "Failed to prepare email" };
    }
    unsubscribeToken = storedToken.token;
  } else if (template.category === "transactional") {
    // Token already used = the address unsubscribed. That's a marketing
    // opt-out, and this send is transactional (it passed the scoped
    // suppression check above), so it still goes out without a
    // List-Unsubscribe header.
    unsubscribeToken = null;
  } else {
    console.warn("Unsubscribe token already used but email not suppressed", {
      email_redacted: redactEmail(normalizedEmail),
    });
    await supabaseAdmin.from("email_send_log").insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: "suppressed",
      error_message: "Unsubscribe token used but email missing from suppressed list",
    });
    return {
      ok: false,
      status: "suppressed",
      reason: "email_suppressed",
      suppressionReason: "unsubscribe_token_used",
      messageId,
    };
  }

  // 4. Render React Email template to HTML and plain text.
  let html: string;
  let plainText: string;
  let resolvedSubject: string;
  try {
    const element = React.createElement(template.component, templateData);
    html = await render(element);
    plainText = await render(element, { plainText: true });
    resolvedSubject =
      typeof template.subject === "function" ? template.subject(templateData) : template.subject;
  } catch (err) {
    console.error("Failed to render email template", {
      error: err,
      templateName,
      recipient_redacted: redactEmail(effectiveRecipient),
    });
    await supabaseAdmin.from("email_send_log").insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: "failed",
      error_message: "Failed to render email template",
    });
    return { ok: false, status: "error", error: "Failed to render email" };
  }

  // 5. Atomically record durable intent and enqueue the pre-rendered email.
  // If pgmq.send fails, Postgres rolls back the pending intent insert so
  // callers (e.g. Stripe webhook retries) can safely retry.
  const { data: enqueueData, error: enqueueError } = await supabaseAdmin.rpc(
    "enqueue_email_with_intent",
    {
      queue_name: "transactional_emails",
      payload: {
        message_id: messageId,
        to: effectiveRecipient,
        from: `${SITE_NAME} <noreply@${FROM_DOMAIN}>`,
        sender_domain: SENDER_DOMAIN,
        subject: resolvedSubject,
        html,
        text: plainText,
        purpose: "transactional",
        label: templateName,
        idempotency_key: idempotencyKey,
        unsubscribe_token: unsubscribeToken,
        queued_at: new Date().toISOString(),
      },
      p_message_id: messageId,
      p_template_name: templateName,
      p_recipient_email: effectiveRecipient,
      p_idempotency_key: explicitIdempotencyKey,
    },
  );

  const enqueueRow = Array.isArray(enqueueData) ? enqueueData[0] : enqueueData;

  if (enqueueError || !enqueueRow || typeof enqueueRow.enqueued !== "boolean") {
    console.error("Failed to enqueue email", {
      error: enqueueError ?? "Missing enqueue_email_with_intent response",
      templateName,
      recipient_redacted: redactEmail(effectiveRecipient),
    });

    await supabaseAdmin.from("email_send_log").insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: "failed",
      error_message: "Failed to enqueue email",
    });

    return { ok: false, status: "error", error: "Failed to enqueue email" };
  }

  if (!enqueueRow.enqueued) {
    console.log("Transactional email already enqueued concurrently; skipping duplicate", {
      templateName,
      recipient_redacted: redactEmail(effectiveRecipient),
    });
    return {
      ok: true,
      status: "already_queued",
      messageId: enqueueRow.existing_message_id ?? messageId,
    };
  }

  console.log("Transactional email enqueued", {
    templateName,
    recipient_redacted: redactEmail(effectiveRecipient),
  });

  return { ok: true, status: "queued", messageId };
}
