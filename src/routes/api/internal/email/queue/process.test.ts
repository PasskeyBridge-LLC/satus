import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Route } from "./process";
import { Route as SendRoute } from "../transactional/send";

// We want to test that missing auth header returns 401
// And invalid auth header returns 403
// Without actually running the whole queue logic which depends on env vars and a complex mock.
// To bypass the queue logic we use a mock for createEmailQueueClient in actual test,
// but for these auth tests we just want to see it fail early or pass auth and throw on createEmailQueueClient.

const { createClient, supabaseAdmin } = vi.hoisted(() => ({
  createClient: vi.fn((): unknown => {
    throw new Error("Auth passed, stopping execution");
  }),
  supabaseAdmin: { from: vi.fn(), rpc: vi.fn() },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin }));

afterEach(() => {
  createClient.mockReset();
  supabaseAdmin.from.mockReset();
  supabaseAdmin.rpc.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type RouteHandler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => Promise<Response>;

function handlers(): { GET?: RouteHandler; POST?: RouteHandler } {
  const found = (
    Route as unknown as {
      options?: { server?: { handlers?: { GET?: RouteHandler; POST?: RouteHandler } } };
    }
  ).options?.server?.handlers;
  if (!found) throw new Error("queue/process handlers are not registered");
  return found;
}

function mockQueue(readBatch: () => unknown[]) {
  vi.stubEnv("RESEND_API_KEY", "fixture-resend-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-service-role");
  vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
  const log: { status: string; message_id: string; error_message?: string }[] = [];
  const rpc = vi.fn((name: string, args: { queue_name: string }) => ({
    data:
      name === "read_email_batch" && args.queue_name === "transactional_emails" ? readBatch() : [],
    error: null,
  }));
  const update = vi.fn();
  const from = () => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      in: (_column: string, ids: string[]) => ({
        eq: (_column: string, status: string) => ({
          data: log.filter((row) => row.status === status && ids.includes(row.message_id)),
          error: null,
        }),
      }),
      single: () => ({ data: null }),
      maybeSingle: () => ({ data: null, error: null }),
      insert: (row: (typeof log)[number]) => {
        log.push(row);
        return { error: null };
      },
      update: (row: unknown) => {
        update(row);
        return chain;
      },
    };
    return chain;
  };
  createClient.mockReturnValue({ rpc, from });
  const run = async () => {
    const response = await handlers().POST!({
      request: new Request("http://localhost/api/internal/email/queue/process", {
        method: "POST",
        headers: { Authorization: "Bearer fixture-service-role" },
      }),
      params: {},
    });
    return response.json();
  };

  return { run, rpc, log, update };
}

describe("process-email-queue endpoint", () => {
  it("returns 401 if missing Authorization header (GET)", async () => {
    // Stub env vars so the pre-checks pass
    vi.stubEnv("RESEND_API_KEY", "re_12345678901234567890");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...");
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");

    const request = new Request("http://localhost/api/internal/email/queue/process", {
      method: "GET",
    });

    const handler = handlers().GET;
    if (!handler) throw new Error("Missing GET handler");

    const response = await handler({ request, params: {} });
    expect(response.status).toBe(401);

    const body = await response.json();
    expect(body).toEqual({ error: "Unauthorized" });
  });

  it("returns 403 if Authorization header is wrong (POST)", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_12345678901234567890");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...");
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");

    const request = new Request("http://localhost/api/internal/email/queue/process", {
      method: "POST",
      headers: {
        Authorization: "Bearer wrong-key",
      },
    });

    const handler = handlers().POST;
    if (!handler) throw new Error("Missing POST handler");

    const response = await handler({ request, params: {} });
    expect(response.status).toBe(403);

    const body = await response.json();
    expect(body).toEqual({ error: "Forbidden" });
  });

  it("passes auth if Bearer matches SUPABASE_SERVICE_ROLE_KEY (POST)", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_12345678901234567890");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "valid-service-key");
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");

    const request = new Request("http://localhost/api/internal/email/queue/process", {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-service-key",
      },
    });

    const handler = handlers().POST;
    if (!handler) throw new Error("Missing POST handler");

    await expect(handler({ request, params: {} })).rejects.toThrow(
      "Auth passed, stopping execution",
    );
  });

  it("passes auth if Bearer matches CRON_SECRET (GET)", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_12345678901234567890");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "valid-service-key");
    vi.stubEnv("CRON_SECRET", "valid-cron-secret");
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");

    const request = new Request("http://localhost/api/internal/email/queue/process", {
      method: "GET",
      headers: {
        Authorization: "Bearer valid-cron-secret",
      },
    });

    const handler = handlers().GET;
    if (!handler) throw new Error("Missing GET handler");

    await expect(handler({ request, params: {} })).rejects.toThrow(
      "Auth passed, stopping execution",
    );
  });

  it.each([
    { scenario: "delivers an unrevoked license", keyMode: "test", environment: "sandbox" },
    { scenario: "delivers an env-scoped idempotency key", keyMode: "live", environment: "live" },
    { scenario: "skips a license revoked after enqueue", keyMode: "live", environment: "live" },
    { scenario: "retries a failed license lookup", keyMode: "test", environment: "sandbox" },
    {
      scenario: "delivers a license with a custom idempotency key",
      keyMode: "live",
      environment: "live",
    },
  ])("$scenario", async ({ scenario, keyMode, environment }) => {
    const serviceKey = "fixture-service-role";
    const licenseKey = `satus_${keyMode}_${"ab".repeat(16)}`;
    const customIdempotencyKey = scenario === "delivers a license with a custom idempotency key";
    const idempotencyKey = customIdempotencyKey
      ? "manual-send-fixture"
      : scenario === "delivers an env-scoped idempotency key"
        ? `license-${environment}-sub_fixture`
        : "license-sub_fixture";
    vi.stubEnv("RESEND_API_KEY", "fixture-resend-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("PUBLIC_SITE_URL", "http://localhost");

    type QueuePayload = {
      html: string;
      text: string;
      message_id: string;
      idempotency_key: string;
    };
    const queue: QueuePayload[] = [];
    const insert = vi.fn(() => Promise.resolve({ error: null }));
    const license = { license_key: licenseKey, revoked_at: null as string | null };
    const lookupLicense = vi.fn(
      (): Promise<{
        data: typeof license | null;
        error: { message: string } | null;
      }> => Promise.resolve({ data: license, error: null }),
    );
    const licenseFilter = vi.fn();
    const lookupCandidates = vi.fn(() =>
      Promise.resolve({
        data: [
          { ...license, license_key: "fixture-with-same-suffix-abab", revoked_at: "fixture" },
          license,
        ],
        error: null,
      }),
    );
    const rpc = vi.fn((name: string, args: { queue_name: string; payload?: QueuePayload }) => {
      if (name === "enqueue_email_with_intent" && args.payload) {
        queue.push(args.payload);
        return Promise.resolve({
          data: [
            {
              enqueued: true,
              queue_msg_id: queue.length,
              existing_message_id: args.payload.message_id,
            },
          ],
          error: null,
        });
      }
      if (name === "delete_email") queue.shift();
      return Promise.resolve({
        data:
          name === "read_email_batch" && args.queue_name === "transactional_emails"
            ? queue.map((message) => ({ msg_id: 1, message }))
            : [],
        error: null,
      });
    });
    const from = (table: string) => {
      if (table === "licenses") {
        const query = {
          select: () => query,
          eq: licenseFilter,
          like: lookupCandidates,
          single: lookupLicense,
        };
        licenseFilter.mockReturnValue(query);
        return query;
      }

      const noRows = { data: null, error: null };
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        limit: () => Promise.resolve({ data: [], error: null }),
        single: () => Promise.resolve(noRows),
        maybeSingle: () =>
          Promise.resolve(
            table === "email_unsubscribe_tokens"
              ? { data: { token: "fixture-unsubscribe-token", used_at: null }, error: null }
              : noRows,
          ),
        then: (resolve: (result: typeof noRows) => void) => resolve(noRows),
        insert,
      };
      return chain;
    };
    createClient.mockReturnValue({ from, rpc });
    supabaseAdmin.from.mockImplementation(from);
    supabaseAdmin.rpc.mockImplementation(rpc);
    const resend = vi.fn((url: string, _init: RequestInit) => {
      if (url !== "https://api.resend.com/emails") throw new Error("Unexpected fetch");
      return Promise.resolve(Response.json({ id: "fixture-email-id" }));
    });
    vi.stubGlobal("fetch", resend);

    const send = (
      SendRoute as unknown as { options: { server: { handlers: { POST: RouteHandler } } } }
    ).options.server.handlers.POST;
    const headers = { Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };
    const queued = await send({
      request: new Request("http://localhost/api/internal/email/transactional/send", {
        method: "POST",
        headers,
        body: JSON.stringify({
          templateName: "license-delivery",
          recipientEmail: "buyer@example.test",
          idempotencyKey,
          templateData: { licenseKey, planLabel: "Pro · monthly" },
        }),
      }),
      params: {},
    });
    expect(await queued.json()).toEqual({ success: true, queued: true });
    expect(queue).toHaveLength(1);
    const [payload] = queue;
    expect(payload.html).toContain(licenseKey);
    expect(payload.text).toContain(`satus activate ${licenseKey}`);
    expect(payload.idempotency_key).toBe(idempotencyKey);

    expect(lookupLicense).not.toHaveBeenCalled();
    const dispatch = async () => {
      const result = await handlers().POST!({
        request: new Request("http://localhost/api/internal/email/queue/process", {
          method: "POST",
          headers,
        }),
        params: {},
      });
      if (customIdempotencyKey) {
        expect(lookupCandidates).toHaveBeenCalledWith("license_key", "%abab");
      } else {
        expect(licenseFilter).toHaveBeenCalledWith("stripe_subscription_id", "sub_fixture");
      }
      expect(licenseFilter).toHaveBeenCalledWith("environment", environment);
      return result.json();
    };

    if (scenario === "skips a license revoked after enqueue") {
      license.revoked_at = "2026-12-21T12:00:00.000Z";
      expect(await dispatch()).toEqual({ processed: 0 });
      expect(resend).not.toHaveBeenCalled();
      expect(insert).toHaveBeenCalledWith({
        message_id: payload.message_id,
        template_name: "license-delivery",
        recipient_email: "buyer@example.test",
        status: "suppressed",
        error_message: "License revoked before dispatch",
      });
      expect(queue).toHaveLength(0);
      return;
    }

    if (scenario === "retries a failed license lookup") {
      lookupLicense.mockResolvedValueOnce({ data: null, error: { message: "403 fixture" } });
      expect(await dispatch()).toEqual({ processed: 0 });
      expect(resend).not.toHaveBeenCalled();
      expect(insert).toHaveBeenCalledWith({
        message_id: payload.message_id,
        template_name: "license-delivery",
        recipient_email: "buyer@example.test",
        status: "failed",
        error_message: "Could not read the queued license",
      });
      expect(rpc).not.toHaveBeenCalledWith("delete_email", expect.anything());
      expect(rpc).not.toHaveBeenCalledWith("move_to_dlq", expect.anything());
      expect(queue).toHaveLength(1);
    }

    expect(await dispatch()).toEqual({ processed: 1 });
    expect(resend).toHaveBeenCalledOnce();
    const [, request] = resend.mock.calls[0];
    expect(request.headers).toMatchObject({ "Idempotency-Key": idempotencyKey });
    expect(JSON.parse(String(request.body))).toMatchObject({
      to: ["buyer@example.test"],
      subject: "Your satus.sh license key",
      html: payload.html,
      text: payload.text,
    });
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ status: "sent", idempotency_key: idempotencyKey }),
    );
    expect(queue).toHaveLength(0);
  });

  it.each(["msg_retry", undefined])(
    "preserves the retry budget through repeated throttles (message_id: %s)",
    async (message_id) => {
      const message = { message_id, to: "buyer@example.test", subject: "Order", text: "Order" };
      let read_ct = 0;
      const { run, rpc, log, update } = mockQueue(() => [
        { msg_id: 42, read_ct: ++read_ct, message },
      ]);
      const resend = vi.fn(
        () => new Response(null, { status: 429, headers: { "Retry-After": "30" } }),
      );
      vi.stubGlobal("fetch", resend);
      for (let i = 0; i < 5; i++) {
        expect(await run()).toEqual({ processed: 0, stopped: "rate_limited" });
      }
      expect(update).toHaveBeenCalledTimes(5);
      expect(log.filter((row) => row.status === "failed")).toHaveLength(0);
      expect(rpc).not.toHaveBeenCalledWith("move_to_dlq", expect.anything());

      // Simulate a throttle logged by a previous worker.
      if (message_id) {
        log.push({
          status: "failed",
          message_id,
          error_message: "Resend API error 429: slow down",
        });
      }
      resend.mockImplementation(() => new Response(null, { status: 500 }));
      for (let i = 0; i < 5; i++) await run();
      expect(log.filter((row) => row.error_message === "Resend API error 500: ")).toHaveLength(5);
      expect(rpc).not.toHaveBeenCalledWith("move_to_dlq", expect.anything());
      await run();
      expect(resend).toHaveBeenCalledTimes(10);
      expect(rpc).toHaveBeenCalledWith("move_to_dlq", {
        source_queue: "transactional_emails",
        dlq_name: "transactional_emails_dlq",
        message_id: 42,
        payload: message,
      });
    },
  );

  it("expires a legacy payload using the enqueue time returned by read_email_batch", async () => {
    const db = new PGlite();
    try {
      const baseline = readFileSync("supabase/migrations/20260805102735_email_infra.sql", "utf8");
      await db.exec(`
        CREATE ROLE service_role;
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE SCHEMA pgmq;
        CREATE FUNCTION pgmq.read(text, int, int)
        RETURNS TABLE(msg_id bigint, read_ct int, enqueued_at timestamptz, message jsonb)
        LANGUAGE sql AS $$
          SELECT 42::bigint, 1, now() - interval '2 hours',
            '{"message_id":"legacy","to":"buyer@example.test"}'::jsonb
        $$;
        ${baseline.slice(
          baseline.indexOf("CREATE OR REPLACE FUNCTION public.read_email_batch"),
          baseline.indexOf("CREATE OR REPLACE FUNCTION public.delete_email"),
        )}
      `);
      const read = () =>
        db.query("SELECT * FROM public.read_email_batch('transactional_emails', 10, 30)");
      await db.exec(
        readFileSync(
          "supabase/migrations/20261227092422_return_email_batch_enqueued_at.sql",
          "utf8",
        ),
      );
      const { rows } = await read();
      expect(rows[0]).toMatchObject({ enqueued_at: expect.any(Date) });
      const { rows: grants } = await db.query(`
        SELECT rolname FROM pg_roles
        WHERE rolname IN ('anon', 'authenticated', 'service_role')
          AND has_function_privilege(rolname, 'public.read_email_batch(text,int,int)', 'EXECUTE')
      `);
      expect(grants).toEqual([{ rolname: "service_role" }]);

      const { run, rpc, log } = mockQueue(() => rows);
      const resend = vi.fn();
      vi.stubGlobal("fetch", resend);
      await run();
      expect(resend).not.toHaveBeenCalled();
      expect(log).toContainEqual(
        expect.objectContaining({ status: "dlq", error_message: "TTL exceeded (60 minutes)" }),
      );
      expect(rpc).toHaveBeenCalledWith("move_to_dlq", expect.objectContaining({ message_id: 42 }));

      await db.exec(
        readFileSync(
          "supabase/rollbacks/20261227092422_return_email_batch_enqueued_at.down.sql",
          "utf8",
        ),
      );
      expect((await read()).rows[0]).toEqual({
        msg_id: 42,
        read_ct: 1,
        message: { message_id: "legacy", to: "buyer@example.test" },
      });
    } finally {
      await db.close();
    }
  });

  it("skips duplicate send on processor retry after delete_email failed", async () => {
    const serviceKey = "fixture-service-role";
    const licenseKey = `satus_live_${"cd".repeat(16)}`;
    vi.stubEnv("RESEND_API_KEY", "fixture-resend-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("PUBLIC_SITE_URL", "http://localhost");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    type SendLogRow = {
      id: string;
      message_id?: string;
      idempotency_key?: string;
      status: string;
    };
    const sendLog: SendLogRow[] = [];
    const queue = [
      {
        msg_id: 42,
        message: {
          message_id: "msg_retry_once",
          idempotency_key: "license-live-sub_retry",
          to: "buyer@example.test",
          from: "satus <noreply@mail.satus.sh>",
          subject: "Your satus.sh license key",
          html: "<p>key</p>",
          text: `satus activate ${licenseKey}`,
          label: "license-delivery",
          queued_at: new Date().toISOString(),
        },
      },
    ];
    let failFirstDelete = true;

    const rpc = vi.fn((name: string, args: { queue_name: string; message_id?: number }) => {
      if (name === "read_email_batch") {
        return Promise.resolve({
          data: args.queue_name === "transactional_emails" ? [...queue] : [],
          error: null,
        });
      }
      if (name === "delete_email") {
        if (failFirstDelete) {
          failFirstDelete = false;
          return Promise.resolve({ data: false, error: { message: "transient delete failure" } });
        }
        const idx = queue.findIndex((m) => m.msg_id === args.message_id);
        if (idx >= 0) queue.splice(idx, 1);
        return Promise.resolve({ data: true, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const from = (table: string) => {
      if (table === "licenses") {
        const query = {
          select: () => query,
          eq: () => query,
          single: () =>
            Promise.resolve({ data: { license_key: licenseKey, revoked_at: null }, error: null }),
        };
        return query;
      }
      const filters: Array<[string, unknown]> = [];
      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filters.push([col, val]);
          return chain;
        },
        in: () => chain,
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => {
          if (table === "email_send_log") {
            const match = sendLog.find((row) =>
              filters.every(([col, val]) => (row as Record<string, unknown>)[col] === val),
            );
            return Promise.resolve({ data: match ?? null, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
        insert: (row: Record<string, unknown>) => {
          if (table === "email_send_log") {
            sendLog.push({ id: `log_${sendLog.length + 1}`, ...(row as Omit<SendLogRow, "id">) });
          }
          return Promise.resolve({ error: null });
        },
        then: (resolve: (result: { data: unknown[]; error: null }) => void) =>
          resolve({ data: [], error: null }),
      };
      return chain;
    };

    createClient.mockReturnValue({ from, rpc });
    const resend = vi.fn(() => Promise.resolve(Response.json({ id: "re_once" })));
    vi.stubGlobal("fetch", resend);

    const headers = { Authorization: `Bearer ${serviceKey}` };
    const first = await handlers().POST!({
      request: new Request("http://localhost/api/internal/email/queue/process", {
        method: "POST",
        headers,
      }),
      params: {},
    });
    expect(await first.json()).toEqual({ processed: 1 });
    expect(queue).toHaveLength(1);

    const second = await handlers().POST!({
      request: new Request("http://localhost/api/internal/email/queue/process", {
        method: "POST",
        headers,
      }),
      params: {},
    });
    expect(await second.json()).toEqual({ processed: 0 });
    expect(resend).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(0);
  });

  it("skips a DLQ replay with a new message_id when the idempotency key was already sent", async () => {
    const serviceKey = "fixture-service-role";
    const licenseKey = `satus_live_${"ef".repeat(16)}`;
    vi.stubEnv("RESEND_API_KEY", "fixture-resend-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("PUBLIC_SITE_URL", "http://localhost");
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const sendLog = [
      {
        id: "log_original",
        message_id: "msg_original",
        idempotency_key: "license-live-sub_dlq",
        status: "sent",
      },
    ];
    const queue = [
      {
        msg_id: 99,
        message: {
          message_id: "msg_dlq_replayed_new_id",
          idempotency_key: "license-live-sub_dlq",
          to: "buyer@example.test",
          from: "satus <noreply@mail.satus.sh>",
          subject: "Your satus.sh license key",
          html: "<p>key</p>",
          text: `satus activate ${licenseKey}`,
          label: "license-delivery",
          queued_at: new Date().toISOString(),
        },
      },
    ];

    const rpc = vi.fn((name: string, args: { queue_name: string; message_id?: number }) => {
      if (name === "read_email_batch") {
        return Promise.resolve({
          data: args.queue_name === "transactional_emails" ? [...queue] : [],
          error: null,
        });
      }
      if (name === "delete_email") {
        const idx = queue.findIndex((m) => m.msg_id === args.message_id);
        if (idx >= 0) queue.splice(idx, 1);
        return Promise.resolve({ data: true, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const from = (table: string) => {
      const filters: Array<[string, unknown]> = [];
      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filters.push([col, val]);
          return chain;
        },
        in: () => chain,
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => {
          if (table === "email_send_log") {
            const match = sendLog.find((row) =>
              filters.every(([col, val]) => (row as Record<string, unknown>)[col] === val),
            );
            return Promise.resolve({ data: match ?? null, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
        insert: () => Promise.resolve({ error: null }),
        then: (resolve: (result: { data: unknown[]; error: null }) => void) =>
          resolve({ data: [], error: null }),
      };
      return chain;
    };

    createClient.mockReturnValue({ from, rpc });
    const resend = vi.fn(() => Promise.resolve(Response.json({ id: "re_should_not_send" })));
    vi.stubGlobal("fetch", resend);

    const res = await handlers().POST!({
      request: new Request("http://localhost/api/internal/email/queue/process", {
        method: "POST",
        headers: { Authorization: `Bearer ${serviceKey}` },
      }),
      params: {},
    });
    expect(await res.json()).toEqual({ processed: 0 });
    expect(resend).not.toHaveBeenCalled();
    expect(queue).toHaveLength(0);
  });

  it("deletes an already-sent message even if writing email_send_log fails", async () => {
    const serviceKey = "fixture-service-role";
    const licenseKey = `satus_live_${"12".repeat(16)}`;
    vi.stubEnv("RESEND_API_KEY", "fixture-resend-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("PUBLIC_SITE_URL", "http://localhost");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const queue = [
      {
        msg_id: 77,
        message: {
          message_id: "msg_log_fail",
          idempotency_key: "license-live-sub_log_fail",
          to: "buyer@example.test",
          from: "satus <noreply@mail.satus.sh>",
          subject: "Your satus.sh license key",
          html: "<p>key</p>",
          text: `satus activate ${licenseKey}`,
          label: "license-delivery",
          queued_at: new Date().toISOString(),
        },
      },
    ];

    const rpc = vi.fn((name: string, args: { queue_name: string; message_id?: number }) => {
      if (name === "read_email_batch") {
        return Promise.resolve({
          data: args.queue_name === "transactional_emails" ? [...queue] : [],
          error: null,
        });
      }
      if (name === "delete_email") {
        const idx = queue.findIndex((m) => m.msg_id === args.message_id);
        if (idx >= 0) queue.splice(idx, 1);
        return Promise.resolve({ data: true, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const from = (table: string) => {
      if (table === "licenses") {
        const query = {
          select: () => query,
          eq: () => query,
          single: () =>
            Promise.resolve({ data: { license_key: licenseKey, revoked_at: null }, error: null }),
        };
        return query;
      }
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        insert: () => Promise.resolve({ error: { message: "transient log write error" } }),
        then: (resolve: (result: { data: unknown[]; error: null }) => void) =>
          resolve({ data: [], error: null }),
      };
      return chain;
    };

    createClient.mockReturnValue({ from, rpc });
    const resend = vi.fn(() => Promise.resolve(Response.json({ id: "re_sent_log_failed" })));
    vi.stubGlobal("fetch", resend);

    const res = await handlers().POST!({
      request: new Request("http://localhost/api/internal/email/queue/process", {
        method: "POST",
        headers: { Authorization: `Bearer ${serviceKey}` },
      }),
      params: {},
    });
    expect(await res.json()).toEqual({ processed: 1 });
    expect(resend).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(0);
    expect(errorSpy).toHaveBeenCalledWith("Failed to log sent email", expect.anything());
  });

  it("fails closed without sending when checking prior sent status errors", async () => {
    const serviceKey = "fixture-service-role";
    const licenseKey = `satus_live_${"34".repeat(16)}`;
    vi.stubEnv("RESEND_API_KEY", "fixture-resend-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("PUBLIC_SITE_URL", "http://localhost");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const queue = [
      {
        msg_id: 88,
        message: {
          message_id: "msg_check_err",
          idempotency_key: "license-live-sub_check_err",
          to: "buyer@example.test",
          from: "satus <noreply@mail.satus.sh>",
          subject: "Your satus.sh license key",
          html: "<p>key</p>",
          text: `satus activate ${licenseKey}`,
          label: "license-delivery",
          queued_at: new Date().toISOString(),
        },
      },
    ];
    const insert = vi.fn(() => Promise.resolve({ error: null }));

    const rpc = vi.fn((name: string, args: { queue_name: string }) => {
      if (name === "read_email_batch") {
        return Promise.resolve({
          data: args.queue_name === "transactional_emails" ? [...queue] : [],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const from = (table: string) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () =>
          table === "email_send_log"
            ? Promise.resolve({ data: null, error: { message: "read timeout" } })
            : Promise.resolve({ data: null, error: null }),
        insert,
        then: (resolve: (result: { data: unknown[]; error: null }) => void) =>
          resolve({ data: [], error: null }),
      };
      return chain;
    };

    createClient.mockReturnValue({ from, rpc });
    const resend = vi.fn(() => Promise.resolve(Response.json({ id: "re_never" })));
    vi.stubGlobal("fetch", resend);

    const res = await handlers().POST!({
      request: new Request("http://localhost/api/internal/email/queue/process", {
        method: "POST",
        headers: { Authorization: `Bearer ${serviceKey}` },
      }),
      params: {},
    });
    expect(await res.json()).toEqual({ processed: 0 });
    expect(resend).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalledWith("delete_email", expect.anything());
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        error_message: "Could not verify prior message send status",
      }),
    );
  });

  it("rejects a queued license-delivery whose idempotency key environment mismatches the key", async () => {
    const serviceKey = "fixture-service-role";
    const sandboxKey = `satus_test_${"56".repeat(16)}`;
    vi.stubEnv("RESEND_API_KEY", "fixture-resend-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("PUBLIC_SITE_URL", "http://localhost");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const queue = [
      {
        msg_id: 91,
        message: {
          message_id: "msg_env_mismatch",
          idempotency_key: "license-live-sub_mismatch",
          to: "buyer@example.test",
          from: "satus <noreply@mail.satus.sh>",
          subject: "Your satus.sh license key",
          html: "<p>key</p>",
          text: `satus activate ${sandboxKey}`,
          label: "license-delivery",
          queued_at: new Date().toISOString(),
        },
      },
    ];
    const insert = vi.fn(() => Promise.resolve({ error: null }));

    const rpc = vi.fn((name: string, args: { queue_name: string }) => {
      if (name === "read_email_batch") {
        return Promise.resolve({
          data: args.queue_name === "transactional_emails" ? [...queue] : [],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const from = () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        insert,
        then: (resolve: (result: { data: unknown[]; error: null }) => void) =>
          resolve({ data: [], error: null }),
      };
      return chain;
    };

    createClient.mockReturnValue({ from, rpc });
    const resend = vi.fn(() => Promise.resolve(Response.json({ id: "re_never" })));
    vi.stubGlobal("fetch", resend);

    const res = await handlers().POST!({
      request: new Request("http://localhost/api/internal/email/queue/process", {
        method: "POST",
        headers: { Authorization: `Bearer ${serviceKey}` },
      }),
      params: {},
    });
    expect(await res.json()).toEqual({ processed: 0 });
    expect(resend).not.toHaveBeenCalled();
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        error_message: "Queued license environment mismatch",
      }),
    );
  });
});
