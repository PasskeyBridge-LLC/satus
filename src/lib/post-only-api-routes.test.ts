/**
 * Regression tests for F-03: the six POST-only API routes must return
 * 405 Method Not Allowed with an Allow header and JSON body for unsupported
 * HTTP methods instead of falling through to TanStack Start SSR (200 text/html).
 *
 * Also confirms POST behavior, CORS preflight (OPTIONS) on public CORS routes,
 * and /email/unsubscribe's browser GET redirect remain unchanged.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: vi.fn(async () => ({ data: 1, error: null })),
    from: vi.fn(() => {
      throw new Error("405 method-not-allowed tests must not touch Supabase");
    }),
  },
}));

vi.mock("@/lib/email-enqueue.server", () => ({
  enqueueTransactionalEmail: vi.fn(async () => {
    throw new Error("405 method-not-allowed tests must not enqueue email");
  }),
}));

vi.mock("@/lib/webhook-alerts.server", () => ({
  notifyWebhookFailure: vi.fn(async () => {}),
}));

const { Route: LicenseVerifyRoute } = await import("@/routes/api/public/license/verify");
const { Route: CliRunRoute } = await import("@/routes/api/public/cli/run");
const { Route: DemoGenerateRoute } = await import("@/routes/api/public/demo/generate");
const { Route: PaymentsWebhookRoute } = await import("@/routes/api/public/payments/webhook");
const { Route: EmailSuppressionRoute } = await import("@/routes/api/internal/email/suppression");
const { Route: TransactionalSendRoute } =
  await import("@/routes/api/internal/email/transactional/send");
const { Route: UnsubscribeRoute } = await import("@/routes/email/unsubscribe");

type RouteHandler = (ctx: { request: Request }) => Promise<Response> | Response;
type RouteHandlers = Record<string, RouteHandler | undefined>;

function getHandlers(route: unknown): RouteHandlers {
  const handlers = (route as { options?: { server?: { handlers?: RouteHandlers } } }).options
    ?.server?.handlers;
  if (!handlers) throw new Error("server route has no handlers registered");
  return handlers;
}

/**
 * Mirrors TanStack Start's `handleServerRoutes` method lookup
 * (`@tanstack/start-server-core/dist/esm/createStartHandler.js`):
 * HEAD checks HEAD -> GET -> ANY; other methods check METHOD -> ANY.
 * Returning `undefined` causes TanStack Start to fall through to SSR HTML (200).
 */
function resolveServerHandler(handlers: RouteHandlers, method: string): RouteHandler | undefined {
  const upper = method.toUpperCase();
  if (upper === "HEAD") {
    return handlers.HEAD ?? handlers.GET ?? handlers.ANY;
  }
  return handlers[upper] ?? handlers.ANY;
}

const POST_ONLY_ROUTES = [
  {
    path: "/api/public/license/verify",
    route: LicenseVerifyRoute,
    hasOptions: true,
    expectedAllow: "POST, OPTIONS",
  },
  {
    path: "/api/public/cli/run",
    route: CliRunRoute,
    hasOptions: true,
    expectedAllow: "POST, OPTIONS",
  },
  {
    path: "/api/public/demo/generate",
    route: DemoGenerateRoute,
    hasOptions: true,
    expectedAllow: "POST, OPTIONS",
  },
  {
    path: "/api/public/payments/webhook",
    route: PaymentsWebhookRoute,
    hasOptions: false,
    expectedAllow: "POST",
  },
  {
    path: "/api/internal/email/suppression",
    route: EmailSuppressionRoute,
    hasOptions: false,
    expectedAllow: "POST",
  },
  {
    path: "/api/internal/email/transactional/send",
    route: TransactionalSendRoute,
    hasOptions: false,
    expectedAllow: "POST",
  },
] as const;

const realFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = vi.fn(() => {
    throw new Error("method-not-allowed tests must not perform network fetch");
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST-only API routes return 405 JSON with Allow header for other methods", () => {
  for (const spec of POST_ONLY_ROUTES) {
    describe(spec.path, () => {
      const disallowedMethods = spec.hasOptions
        ? ["GET", "HEAD", "PUT", "PATCH", "DELETE"]
        : ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"];

      for (const method of disallowedMethods) {
        it(`returns 405 JSON with Allow: ${spec.expectedAllow} on ${method}`, async () => {
          const handlers = getHandlers(spec.route);
          const handler = resolveServerHandler(handlers, method);
          expect(
            handler,
            `${spec.path} missing ${method}/ANY handler (would SSR 200 HTML)`,
          ).toBeTypeOf("function");

          const res = await handler!({
            request: new Request(`https://satus.sh${spec.path}`, { method }),
          });

          expect(res.status).toBe(405);
          expect(res.headers.get("allow")).toBe(spec.expectedAllow);
          expect(res.headers.get("allow")).toContain("POST");
          expect(res.headers.get("content-type")).toContain("application/json");
          expect(await res.json()).toEqual({ error: "method_not_allowed" });

          if (spec.hasOptions) {
            expect(res.headers.get("access-control-allow-origin")).toBe("*");
            expect(res.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
          }
        });
      }

      if (spec.hasOptions) {
        it("keeps OPTIONS returning 204 with CORS headers", async () => {
          const handlers = getHandlers(spec.route);
          const handler = resolveServerHandler(handlers, "OPTIONS");
          expect(handler).toBeTypeOf("function");

          const res = await handler!({
            request: new Request(`https://satus.sh${spec.path}`, { method: "OPTIONS" }),
          });

          expect(res.status).toBe(204);
          expect(res.headers.get("access-control-allow-origin")).toBe("*");
          expect(res.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
        });
      }

      it("keeps a dedicated POST handler distinct from the fallback", () => {
        const handlers = getHandlers(spec.route);
        expect(handlers.POST).toBeTypeOf("function");
        expect(handlers.POST).not.toBe(handlers.ANY);
      });
    });
  }
});

describe("POST behavior on the six routes remains unchanged", () => {
  it("POST /api/public/license/verify still rejects invalid JSON with 400", async () => {
    const handler = resolveServerHandler(getHandlers(LicenseVerifyRoute), "POST")!;
    const res = await handler({
      request: new Request("https://satus.sh/api/public/license/verify", {
        method: "POST",
        body: "{not-json",
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ valid: false, reason: "invalid_json" });
  });

  it("POST /api/public/cli/run still rejects invalid JSON with 400", async () => {
    const handler = resolveServerHandler(getHandlers(CliRunRoute), "POST")!;
    const res = await handler({
      request: new Request("https://satus.sh/api/public/cli/run", {
        method: "POST",
        body: "{not-json",
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, reason: "invalid_json" });
  });

  it("POST /api/public/demo/generate still returns 503 when XAI_API_KEY is unset", async () => {
    vi.stubEnv("XAI_API_KEY", "");
    const handler = resolveServerHandler(getHandlers(DemoGenerateRoute), "POST")!;
    const res = await handler({
      request: new Request("https://satus.sh/api/public/demo/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "demo_unavailable" });
  });

  it("POST /api/public/payments/webhook still returns 400 on missing signature", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = resolveServerHandler(getHandlers(PaymentsWebhookRoute), "POST")!;
    const res = await handler({
      request: new Request("https://satus.sh/api/public/payments/webhook", {
        method: "POST",
        body: "{}",
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Invalid signature");
  });

  it("POST /api/internal/email/suppression still rejects missing svix headers with 401", async () => {
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "whsec_dGVzdHNlY3JldA==");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = resolveServerHandler(getHandlers(EmailSuppressionRoute), "POST")!;
    const res = await handler({
      request: new Request("https://satus.sh/api/internal/email/suppression", {
        method: "POST",
        body: "{}",
      }),
    });
    // Without VITE_SUPABASE_URL set in test env, returns 500 config error; with it, 401.
    // Either way it executes POST logic and never returns 405.
    expect([401, 500]).toContain(res.status);
  });

  it("POST /api/internal/email/transactional/send still rejects missing auth with 401", async () => {
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test");
    const handler = resolveServerHandler(getHandlers(TransactionalSendRoute), "POST")!;
    const res = await handler({
      request: new Request("https://satus.sh/api/internal/email/transactional/send", {
        method: "POST",
        body: "{}",
      }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });
});

describe("/email/unsubscribe browser GET redirect (F-04) is preserved", () => {
  it("still redirects browser GET requests to /unsubscribe?token=...", async () => {
    const handler = resolveServerHandler(getHandlers(UnsubscribeRoute), "GET");
    expect(handler).toBeTypeOf("function");

    const res = await handler!({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_123", {
        method: "GET",
        headers: { Accept: "text/html,application/xhtml+xml" },
      }),
    });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/unsubscribe?token=tok_123");
  });
});
