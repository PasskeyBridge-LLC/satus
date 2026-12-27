import { createClient } from "@supabase/supabase-js";
import { createFileRoute } from "@tanstack/react-router";

const GET_RESPONSE_HEADERS = {
  Vary: "Accept",
  "Cache-Control": "no-store",
} as const;

function redactEmail(email: string | null | undefined): string {
  if (!email) return "***";
  const [localPart, domain] = email.split("@");
  if (!localPart || !domain) return "***";
  return `${localPart[0]}***@${domain}`;
}

function parseAcceptQuality(accept: string, targetType: string): number | null {
  let best: number | null = null;
  for (const part of accept.split(",")) {
    const [rawRange, ...params] = part.split(";").map((s) => s.trim());
    if (!rawRange || rawRange.toLowerCase() !== targetType) continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.split("=").map((s) => s.trim());
      if (key?.toLowerCase() === "q" && value !== undefined) {
        const parsed = Number.parseFloat(value);
        q = Number.isNaN(parsed) ? 0 : parsed;
      }
    }
    if (best === null || q > best) {
      best = q;
    }
  }
  return best;
}

function prefersHtml(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  const htmlQ = parseAcceptQuality(accept, "text/html");
  const jsonQ = parseAcceptQuality(accept, "application/json");
  if (htmlQ !== null && htmlQ > 0) {
    return jsonQ === null || htmlQ >= jsonQ;
  }
  return request.headers.get("sec-fetch-dest")?.toLowerCase() === "document";
}

export const Route = createFileRoute("/email/unsubscribe")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        // Extract token from query params
        const url = new URL(request.url);
        const token = url.searchParams.get("token");

        // Browser navigations (e.g. clicking a List-Unsubscribe link in a mail
        // client) redirect to the human confirmation page without mutating any
        // state. API fetches from /unsubscribe keep receiving JSON.
        if (prefersHtml(request)) {
          const target = token ? `/unsubscribe?token=${encodeURIComponent(token)}` : "/unsubscribe";
          return new Response(null, {
            status: 302,
            headers: {
              Location: target,
              ...GET_RESPONSE_HEADERS,
            },
          });
        }

        const supabaseUrl = process.env.SUPABASE_URL || import.meta.env.VITE_SUPABASE_URL;
        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

        if (!supabaseUrl || !supabaseServiceKey) {
          return Response.json(
            { error: "Server configuration error" },
            { status: 500, headers: GET_RESPONSE_HEADERS },
          );
        }

        if (!token) {
          return Response.json(
            { error: "Token is required" },
            { status: 400, headers: GET_RESPONSE_HEADERS },
          );
        }

        const supabase = createClient(supabaseUrl, supabaseServiceKey);

        // Look up the token (read-only; never consume on GET)
        const { data: tokenRecord, error: lookupError } = await supabase
          .from("email_unsubscribe_tokens")
          .select("*")
          .eq("token", token)
          .maybeSingle();

        if (lookupError || !tokenRecord) {
          return Response.json(
            { error: "Invalid or expired token" },
            { status: 404, headers: GET_RESPONSE_HEADERS },
          );
        }

        if (tokenRecord.used_at) {
          return Response.json(
            { valid: false, reason: "already_unsubscribed" },
            { headers: GET_RESPONSE_HEADERS },
          );
        }

        return Response.json({ valid: true }, { headers: GET_RESPONSE_HEADERS });
      },

      POST: async ({ request }) => {
        const supabaseUrl = process.env.SUPABASE_URL || import.meta.env.VITE_SUPABASE_URL;
        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

        if (!supabaseUrl || !supabaseServiceKey) {
          return Response.json({ error: "Server configuration error" }, { status: 500 });
        }

        // Extract token from query params (always present for RFC 8058 one-click)
        const url = new URL(request.url);
        let token: string | null = url.searchParams.get("token");

        // Detect RFC 8058 one-click unsubscribe: POST with form-encoded body
        // containing "List-Unsubscribe=One-Click". Email clients (Gmail, Apple Mail,
        // etc.) send this when the user clicks "Unsubscribe" in the mail UI.
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.includes("application/x-www-form-urlencoded")) {
          const formText = await request.text();
          const params = new URLSearchParams(formText);
          // For one-click, token comes from query param (already set above).
          // Otherwise, token may be in the form body.
          if (!params.get("List-Unsubscribe")) {
            const formToken = params.get("token");
            if (formToken) {
              token = formToken;
            }
          }
        } else {
          // JSON body (from the app's unsubscribe page)
          try {
            const body = await request.json();
            if (body.token) {
              token = body.token;
            }
          } catch {
            // Fall through—token stays from query param
          }
        }

        if (!token) {
          return Response.json({ error: "Token is required" }, { status: 400 });
        }

        const supabase = createClient(supabaseUrl, supabaseServiceKey);

        // Look up the token
        const { data: tokenRecord, error: lookupError } = await supabase
          .from("email_unsubscribe_tokens")
          .select("*")
          .eq("token", token)
          .maybeSingle();

        if (lookupError || !tokenRecord) {
          return Response.json({ error: "Invalid or expired token" }, { status: 404 });
        }

        if (tokenRecord.used_at) {
          return Response.json({ success: false, reason: "already_unsubscribed" });
        }

        // Insert suppression BEFORE marking the token used so a transient
        // suppressed_emails failure never burns the token and locks out retries.
        // ignoreDuplicates preserves existing bounce/complaint suppressions.
        const { error: suppressError } = await supabase
          .from("suppressed_emails")
          .upsert(
            { email: tokenRecord.email.toLowerCase(), reason: "unsubscribe" },
            { onConflict: "email", ignoreDuplicates: true },
          );

        if (suppressError) {
          console.error("Failed to suppress email", {
            error: suppressError,
            email_redacted: redactEmail(tokenRecord.email),
          });
          return Response.json({ error: "Failed to process unsubscribe" }, { status: 500 });
        }

        // Atomic check-and-update to avoid TOCTOU race
        const { data: updated, error: updateError } = await supabase
          .from("email_unsubscribe_tokens")
          .update({ used_at: new Date().toISOString() })
          .eq("token", token)
          .is("used_at", null)
          .select()
          .maybeSingle();

        if (updateError) {
          console.error("Failed to mark token as used", {
            error: updateError,
            token_prefix: token.slice(0, 8),
          });
          return Response.json({ error: "Failed to process unsubscribe" }, { status: 500 });
        }

        if (!updated) {
          return Response.json({ success: false, reason: "already_unsubscribed" });
        }

        console.log("Email unsubscribed", {
          email_redacted: redactEmail(tokenRecord.email),
        });

        return Response.json({ success: true });
      },
    },
  },
});
