/**
 * Regression tests for F-05: per-IP rate limiting on all five public API
 * routes must derive the caller IP from Vercel's trusted headers
 * (`x-vercel-forwarded-for`, then `x-real-ip`), ignore untrusted
 * `cf-connecting-ip`, treat blank headers as missing, and still enforce the
 * rate limit when no trusted IP header is available.
 */

import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnqueueTransactionalEmailInput,
  EnqueueTransactionalEmailResult,
} from "@/lib/email-enqueue.server";

type RpcCall = {
  fn: string;
  args: { p_bucket: string; p_key: string; p_window_seconds: number };
};

const { counters, rpcCalls, waitlistInserts, enqueueMock } = vi.hoisted(() => ({
  counters: new Map<string, number>(),
  rpcCalls: [] as RpcCall[],
  waitlistInserts: [] as Array<Record<string, unknown>>,
  enqueueMock: vi.fn<
    (input: EnqueueTransactionalEmailInput) => Promise<EnqueueTransactionalEmailResult>
  >(async () => ({
    ok: true,
    status: "queued",
    messageId: "msg_1",
  })),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: vi.fn(async (fn: string, args: RpcCall["args"]) => {
      rpcCalls.push({ fn, args });
      if (fn !== "check_rate_limit") {
        throw new Error(`unexpected rpc in rate-limit test: ${fn}`);
      }
      const bucketKey = `${args.p_bucket}:${args.p_key}`;
      const next = (counters.get(bucketKey) ?? 0) + 1;
      counters.set(bucketKey, next);
      return { data: next, error: null };
    }),
    auth: {
      admin: {
        generateLink: vi.fn(async () => ({
          data: { properties: { action_link: "https://satus.sh/auth/mock" } },
          error: null,
        })),
      },
    },
    from: vi.fn((table: string) => {
      if (table === "licenses") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        };
      }
      if (table === "waitlist_signups") {
        return {
          insert: (row: Record<string, unknown>) => {
            waitlistInserts.push(row);
            return {
              select: async () => ({ data: [{ id: "wl_1" }], error: null }),
            };
          },
        };
      }
      if (table === "satus_runs") {
        const chain = {
          insert: () => chain,
          upsert: async () => ({ error: null }),
          select: () => chain,
          single: async () => ({
            data: { id: "00000000-0000-4000-8000-000000000001" },
            error: null,
          }),
        };
        return chain;
      }
      if (table === "email_send_state") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { retry_after_until: null }, error: null }),
            }),
          }),
        };
      }
      if (table === "suppressed_emails") {
        return {
          select: async () => ({ error: null }),
        };
      }
      if (table === "e2e_health_log") {
        return {
          insert: async () => ({ error: null }),
        };
      }
      throw new Error(`unexpected table in rate-limit test: ${table}`);
    }),
  },
}));

vi.mock("@/lib/email-enqueue.server", () => ({
  enqueueTransactionalEmail: enqueueMock,
}));

vi.mock("@/instrument.server", () => ({
  loadServerSentry: async () => null,
}));

const { Route: LicenseVerifyRoute } = await import("@/routes/api/public/license/verify");
const { Route: WaitlistRoute } = await import("@/routes/api/public/waitlist");
const { Route: DemoGenerateRoute } = await import("@/routes/api/public/demo/generate");
const { Route: CliRunRoute } = await import("@/routes/api/public/cli/run");
const { Route: E2eHealthRoute, SECRET_HEADER: E2E_SECRET_HEADER } =
  await import("@/routes/api/public/hooks/e2e-health");

type RouteHandler = (ctx: { request: Request }) => Promise<Response>;

function getHandler(route: unknown, method: "GET" | "POST"): RouteHandler {
  const h = (route as { options?: { server?: { handlers?: Record<string, RouteHandler> } } })
    .options?.server?.handlers?.[method];
  if (!h) throw new Error(`${method} handler not registered`);
  return h;
}

const E2E_SECRET = "s".repeat(64);
const LICENSE_KEY = "satus_live_" + "ab".repeat(16);

function sha256Prefix(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 32);
}

type RouteCase = {
  name: string;
  bucket: string;
  limit: number;
  invoke: (headers: Record<string, string>) => Promise<Response>;
};

const ROUTE_CASES: RouteCase[] = [
  {
    name: "POST /api/public/license/verify",
    bucket: "license_verify",
    limit: 60,
    invoke: (headers) =>
      getHandler(
        LicenseVerifyRoute,
        "POST",
      )({
        request: new Request("https://satus.sh/api/public/license/verify", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ key: LICENSE_KEY }),
        }),
      }),
  },
  {
    name: "POST /api/public/waitlist",
    bucket: "waitlist_signup",
    limit: 5,
    invoke: (headers) =>
      getHandler(
        WaitlistRoute,
        "POST",
      )({
        request: new Request("https://satus.sh/api/public/waitlist", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ email: "user@example.com", tier: "team" }),
        }),
      }),
  },
  {
    name: "POST /api/public/demo/generate",
    bucket: "demo_generate_ip",
    limit: 10,
    invoke: (headers) =>
      getHandler(
        DemoGenerateRoute,
        "POST",
      )({
        request: new Request("https://satus.sh/api/public/demo/generate", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({
            profile: "saas",
            rows: 1,
            tables: [
              {
                name: "users",
                columns: [
                  {
                    name: "email",
                    dataType: "text",
                    udtName: "text",
                    nullable: false,
                    maxLength: null,
                  },
                ],
              },
            ],
          }),
        }),
      }),
  },
  {
    name: "POST /api/public/cli/run",
    bucket: "cli_run",
    limit: 60,
    invoke: (headers) =>
      getHandler(
        CliRunRoute,
        "POST",
      )({
        request: new Request("https://satus.sh/api/public/cli/run", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({
            status: "success",
            cli_version: "0.3.14",
            environment: "dev",
            table_count: 1,
            total_rows: 1,
          }),
        }),
      }),
  },
  {
    name: "GET /api/public/hooks/e2e-health",
    bucket: "e2e_health_ip",
    limit: 10,
    invoke: (headers) =>
      getHandler(
        E2eHealthRoute,
        "GET",
      )({
        request: new Request("https://satus.sh/api/public/hooks/e2e-health?by=test", {
          method: "GET",
          headers: { [E2E_SECRET_HEADER]: E2E_SECRET, ...headers },
        }),
      }),
  },
  {
    name: "POST /api/public/hooks/e2e-health",
    bucket: "e2e_health_ip",
    limit: 10,
    invoke: (headers) =>
      getHandler(
        E2eHealthRoute,
        "POST",
      )({
        request: new Request("https://satus.sh/api/public/hooks/e2e-health", {
          method: "POST",
          headers: { [E2E_SECRET_HEADER]: E2E_SECRET, ...headers },
        }),
      }),
  },
];

const realFetch = globalThis.fetch;

beforeEach(() => {
  counters.clear();
  rpcCalls.length = 0;
  waitlistInserts.length = 0;
  enqueueMock.mockClear();
  vi.stubEnv("XAI_API_KEY", "test-xai-key");
  vi.stubEnv("E2E_HEALTH_SECRET", E2E_SECRET);
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/chat/completions")) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "emit_rows",
                      arguments: JSON.stringify({ users: [{ email: "a@example.com" }] }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/api/public/license/verify")) {
      return new Response(JSON.stringify({ valid: true, plan: "monitor" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/api/public/payments/webhook")) {
      return new Response(JSON.stringify({ error: "missing_signature" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch in rate-limit test: ${url}`);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(ROUTE_CASES)("$name trusted Vercel client IP rate limiting", (routeCase) => {
  it("does not create a new rate-limit bucket when cf-connecting-ip is rotated", async () => {
    const trustedIp = "203.0.113.42";
    const expectedKey = sha256Prefix(trustedIp);

    for (let i = 1; i <= routeCase.limit; i += 1) {
      const res = await routeCase.invoke({
        "x-vercel-forwarded-for": `${trustedIp}, 10.0.0.1`,
        "cf-connecting-ip": `198.51.100.${i}`,
      });
      expect(res.status).toBe(200);
    }

    const blocked = await routeCase.invoke({
      "x-vercel-forwarded-for": `${trustedIp}, 10.0.0.1`,
      "cf-connecting-ip": "192.0.2.250",
    });
    expect(blocked.status).toBe(429);

    const ipBucketCalls = rpcCalls.filter((c) => c.args.p_bucket === routeCase.bucket);
    expect(ipBucketCalls).toHaveLength(routeCase.limit + 1);
    expect(new Set(ipBucketCalls.map((c) => c.args.p_key))).toEqual(new Set([expectedKey]));
  });

  it("falls back from blank x-vercel-forwarded-for to x-real-ip and ignores cf-connecting-ip", async () => {
    const realIp = "198.51.100.77";
    const expectedKey = sha256Prefix(realIp);

    const res = await routeCase.invoke({
      "x-vercel-forwarded-for": "   ",
      "x-real-ip": realIp,
      "cf-connecting-ip": "192.0.2.99",
    });
    expect(res.status).toBe(200);

    const ipBucketCalls = rpcCalls.filter((c) => c.args.p_bucket === routeCase.bucket);
    expect(ipBucketCalls).toHaveLength(1);
    expect(ipBucketCalls[0]?.args.p_key).toBe(expectedKey);
  });

  it("does not skip the rate limit when cf-connecting-ip is empty and no trusted IP is present", async () => {
    for (let i = 1; i <= routeCase.limit; i += 1) {
      const res = await routeCase.invoke({
        "cf-connecting-ip": "",
      });
      expect(res.status).toBe(200);
    }

    const blocked = await routeCase.invoke({
      "cf-connecting-ip": "",
    });
    expect(blocked.status).toBe(429);

    const ipBucketCalls = rpcCalls.filter((c) => c.args.p_bucket === routeCase.bucket);
    expect(ipBucketCalls).toHaveLength(routeCase.limit + 1);
    expect(new Set(ipBucketCalls.map((c) => c.args.p_key))).toEqual(new Set(["unknown"]));
  });

  it("still uses the trusted IP bucket when cf-connecting-ip is empty", async () => {
    const trustedIp = "203.0.113.88";
    const expectedKey = sha256Prefix(trustedIp);

    for (let i = 1; i <= routeCase.limit; i += 1) {
      const res = await routeCase.invoke({
        "x-vercel-forwarded-for": trustedIp,
        "cf-connecting-ip": "",
      });
      expect(res.status).toBe(200);
    }

    const blocked = await routeCase.invoke({
      "x-vercel-forwarded-for": trustedIp,
      "cf-connecting-ip": "",
    });
    expect(blocked.status).toBe(429);

    const ipBucketCalls = rpcCalls.filter((c) => c.args.p_bucket === routeCase.bucket);
    expect(ipBucketCalls).toHaveLength(routeCase.limit + 1);
    expect(new Set(ipBucketCalls.map((c) => c.args.p_key))).toEqual(new Set([expectedKey]));
  });
});

describe("waitlist ip_hash persistence", () => {
  it("stores the trusted Vercel IP hash and null when no trusted IP header exists", async () => {
    const handler = getHandler(WaitlistRoute, "POST");
    const trustedIp = "203.0.113.91";

    await handler({
      request: new Request("https://satus.sh/api/public/waitlist", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": trustedIp,
          "cf-connecting-ip": "192.0.2.1",
        },
        body: JSON.stringify({ email: "one@example.com", tier: "team" }),
      }),
    });

    await handler({
      request: new Request("https://satus.sh/api/public/waitlist", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "192.0.2.2",
        },
        body: JSON.stringify({ email: "two@example.com", tier: "team" }),
      }),
    });

    expect(waitlistInserts[0]?.ip_hash).toBe(sha256Prefix(trustedIp));
    expect(waitlistInserts[1]?.ip_hash).toBeNull();
  });
});
