import { createFileRoute } from "@tanstack/react-router";
import { enqueueTransactionalEmail } from "@/lib/email-enqueue.server";
import type { TemplateData } from "@/lib/email-templates/registry";
import { methodNotAllowed } from "@/lib/method-not-allowed.server";

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const Route = createFileRoute("/api/internal/email/transactional/send")({
  server: {
    handlers: {
      ANY: async () => methodNotAllowed("POST"),

      POST: async ({ request }) => {
        const supabaseUrl = process.env.SUPABASE_URL || import.meta.env.VITE_SUPABASE_URL;
        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

        if (!supabaseUrl || !supabaseServiceKey) {
          console.error("Missing required environment variables");
          return Response.json({ error: "Server configuration error" }, { status: 500 });
        }

        // Verify the caller has a valid service-role bearer token.
        // In TanStack, there is no Supabase gateway—we validate the token ourselves.
        const authHeader = request.headers.get("Authorization");
        if (!authHeader?.startsWith("Bearer ")) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }

        const token = authHeader.slice("Bearer ".length).trim();

        // Internal-only endpoint: only the service-role key is accepted.
        // User JWTs are rejected to prevent any authenticated end-user from
        // triggering arbitrary sends.
        if (!constantTimeEqual(token, supabaseServiceKey)) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }

        // Parse request body
        let templateName: string;
        let recipientEmail: string | undefined;
        let idempotencyKey: string | undefined;
        let templateData: TemplateData = {};
        try {
          const body = await request.json();
          templateName = body.templateName || body.template_name;
          recipientEmail = body.recipientEmail || body.recipient_email;
          idempotencyKey = body.idempotencyKey || body.idempotency_key;
          if (body.templateData && typeof body.templateData === "object") {
            templateData = body.templateData;
          }
        } catch {
          return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
        }

        const result = await enqueueTransactionalEmail({
          templateName,
          recipientEmail,
          idempotencyKey,
          templateData,
        });

        switch (result.status) {
          case "queued":
            return Response.json({ success: true, queued: true });
          case "already_queued":
            return Response.json({ success: true, queued: false, duplicate: true });
          case "suppressed":
            return Response.json({ success: false, reason: "email_suppressed" });
          case "invalid":
            return Response.json({ error: result.error }, { status: result.httpStatus });
          case "error":
            return Response.json({ error: result.error }, { status: 500 });
        }
      },
    },
  },
});
