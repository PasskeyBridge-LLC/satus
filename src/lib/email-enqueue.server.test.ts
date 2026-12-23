import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-email/components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@react-email/components")>();
  return {
    ...actual,
    render: vi.fn(async (_el: unknown, opts?: { plainText?: boolean }) =>
      opts?.plainText ? "plain text body" : "<html>body</html>",
    ),
  };
});

type DbCall = { op: string; table?: string; payload?: unknown };

const dbCalls: DbCall[] = [];
let existingIntentResult: {
  data: Array<{ message_id: string | null; status: string }> | null;
  error: unknown;
} = {
  data: [],
  error: null,
};
let suppressedResult: { data: { id: string; reason: string } | null; error: unknown } = {
  data: null,
  error: null,
};
let tokenLookupResult: {
  data: { token: string; used_at: string | null } | null;
  error: unknown;
} = {
  data: { token: "tok_existing", used_at: null },
  error: null,
};
let rpcResult: {
  data: Array<{
    enqueued: boolean;
    queue_msg_id: number | null;
    existing_message_id: string | null;
  }> | null;
  error: unknown;
} = {
  data: [{ enqueued: true, queue_msg_id: 1, existing_message_id: null }],
  error: null,
};

const dbStub = {
  from: (table: string) => {
    dbCalls.push({ op: "from", table });
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === "suppressed_emails") return suppressedResult;
            if (table === "email_unsubscribe_tokens") return tokenLookupResult;
            return { data: null, error: null };
          },
          in: () => ({
            limit: async () => {
              if (table === "email_send_log") return existingIntentResult;
              return { data: [], error: null };
            },
          }),
        }),
      }),
      insert: async (row: unknown) => {
        dbCalls.push({ op: "insert", table, payload: row });
        return { error: null };
      },
      upsert: async (row: unknown) => {
        dbCalls.push({ op: "upsert", table, payload: row });
        return { error: null };
      },
      delete: () => {
        dbCalls.push({ op: "delete", table });
        throw new Error(`unexpected delete on ${table}`);
      },
      update: () => {
        dbCalls.push({ op: "update", table });
        throw new Error(`unexpected update on ${table}`);
      },
    };
  },
  rpc: async (fn: string, args: unknown) => {
    dbCalls.push({ op: `rpc:${fn}`, payload: args });
    return rpcResult;
  },
};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: dbStub,
}));

const { enqueueTransactionalEmail } = await import("./email-enqueue.server");
const { Route: SendRoute } = await import("@/routes/api/internal/email/transactional/send");

type PostHandler = (ctx: { request: Request }) => Promise<Response>;
function sendPostHandler(): PostHandler {
  const h = (
    SendRoute as unknown as { options?: { server?: { handlers?: { POST?: PostHandler } } } }
  ).options?.server?.handlers?.POST;
  if (!h) throw new Error("transactional send POST handler not registered");
  return h;
}

const realFetch = globalThis.fetch;

beforeEach(() => {
  dbCalls.length = 0;
  existingIntentResult = { data: [], error: null };
  suppressedResult = { data: null, error: null };
  tokenLookupResult = { data: { token: "tok_existing", used_at: null }, error: null };
  rpcResult = {
    data: [{ enqueued: true, queue_msg_id: 1, existing_message_id: null }],
    error: null,
  };
  globalThis.fetch = vi.fn(() => {
    throw new Error("enqueueTransactionalEmail must not perform HTTP fetch");
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("enqueueTransactionalEmail", () => {
  it("enqueues license-delivery in-process without HTTP fetch", async () => {
    const result = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "Buyer@Example.com",
      idempotencyKey: "license-sub_123",
      templateData: {
        licenseKey: "satus_test_example_placeholder_key",
        planLabel: "Pro · monthly",
        renewsOn: "2027-01-21",
      },
    });

    expect(result).toMatchObject({ ok: true, status: "queued" });
    expect(globalThis.fetch).not.toHaveBeenCalled();

    const rpcCall = dbCalls.find((c) => c.op === "rpc:enqueue_email_with_intent");
    expect(rpcCall?.payload).toMatchObject({
      queue_name: "transactional_emails",
      p_template_name: "license-delivery",
      p_recipient_email: "Buyer@Example.com",
      p_idempotency_key: "license-sub_123",
      payload: {
        to: "Buyer@Example.com",
        label: "license-delivery",
        idempotency_key: "license-sub_123",
        unsubscribe_token: "tok_existing",
      },
    });
  });

  it("short-circuits when a durable pending or sent intent already exists", async () => {
    existingIntentResult = {
      data: [{ message_id: "msg_existing", status: "sent" }],
      error: null,
    };

    const result = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "Buyer@Example.com",
      idempotencyKey: "license-live-sub_123",
    });

    expect(result).toEqual({
      ok: true,
      status: "already_queued",
      messageId: "msg_existing",
    });
    expect(dbCalls.some((c) => c.op === "rpc:enqueue_email_with_intent")).toBe(false);
    expect(dbCalls.some((c) => c.table === "suppressed_emails")).toBe(false);
  });

  it("fails closed when the durable intent lookup errors", async () => {
    existingIntentResult = { data: null, error: { message: "db timeout" } };
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "Buyer@Example.com",
      idempotencyKey: "license-live-sub_err",
    });

    expect(result).toEqual({
      ok: false,
      status: "error",
      error: "Failed to verify email delivery intent",
    });
    expect(dbCalls.some((c) => c.op === "rpc:enqueue_email_with_intent")).toBe(false);
  });

  it("returns already_queued when a concurrent caller wins enqueue_email_with_intent", async () => {
    rpcResult = {
      data: [{ enqueued: false, queue_msg_id: null, existing_message_id: "msg_winner" }],
      error: null,
    };

    const result = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "Buyer@Example.com",
      idempotencyKey: "license-live-sub_race",
    });

    expect(result).toEqual({
      ok: true,
      status: "already_queued",
      messageId: "msg_winner",
    });
  });

  it("blocks bounced recipients without altering suppressed_emails rows", async () => {
    suppressedResult = { data: { id: "sup_1", reason: "bounce" }, error: null };

    const result = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "bounced@example.com",
      idempotencyKey: "license-sub_bounced",
    });

    expect(result).toMatchObject({
      ok: false,
      status: "suppressed",
      reason: "email_suppressed",
      suppressionReason: "bounce",
    });
    expect(dbCalls.some((c) => c.op === "rpc:enqueue_email_with_intent")).toBe(false);
    expect(
      dbCalls.some(
        (c) =>
          c.table === "suppressed_emails" &&
          (c.op === "delete" || c.op === "update" || c.op === "insert" || c.op === "upsert"),
      ),
    ).toBe(false);
    expect(
      dbCalls.some(
        (c) =>
          c.op === "insert" &&
          c.table === "email_send_log" &&
          (c.payload as { status?: string }).status === "suppressed",
      ),
    ).toBe(true);
  });

  it("delivers transactional license-delivery to marketing-unsubscribed recipients", async () => {
    suppressedResult = { data: { id: "sup_2", reason: "unsubscribe" }, error: null };
    tokenLookupResult = {
      data: { token: "tok_used", used_at: "2026-09-01T00:00:00Z" },
      error: null,
    };

    const result = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "unsub@example.com",
      idempotencyKey: "license-sub_unsub",
    });

    expect(result).toMatchObject({ ok: true, status: "queued" });
    const rpcCall = dbCalls.find((c) => c.op === "rpc:enqueue_email_with_intent");
    expect(rpcCall?.payload).toMatchObject({
      payload: { unsubscribe_token: null },
    });
  });

  it("fails closed when suppression lookup errors", async () => {
    suppressedResult = { data: null, error: { message: "connection lost" } };
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "buyer@example.com",
      idempotencyKey: "license-sub_err",
    });

    expect(result).toEqual({
      ok: false,
      status: "error",
      error: "Failed to verify suppression status",
    });
    expect(dbCalls.some((c) => c.op === "rpc:enqueue_email_with_intent")).toBe(false);
  });

  it("returns error when enqueue_email_with_intent RPC fails", async () => {
    rpcResult = { data: null, error: { message: "pgmq unavailable" } };
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "buyer@example.com",
      idempotencyKey: "license-sub_rpc_fail",
    });

    expect(result).toEqual({
      ok: false,
      status: "error",
      error: "Failed to enqueue email",
    });
    expect(
      dbCalls.some(
        (c) =>
          c.op === "insert" &&
          c.table === "email_send_log" &&
          (c.payload as { status?: string }).status === "failed",
      ),
    ).toBe(true);
  });

  it("skips intent lookup and enqueues independently when idempotencyKey is omitted or blank", async () => {
    // Even if email_send_log contains rows, calls without an explicit key must
    // not query email_send_log or deduplicate against NULL-key rows.
    existingIntentResult = {
      data: [{ message_id: "legacy_null_row", status: "sent" }],
      error: null,
    };

    const first = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "buyer@example.com",
    });
    const second = await enqueueTransactionalEmail({
      templateName: "license-delivery",
      recipientEmail: "buyer@example.com",
      idempotencyKey: "   ",
    });

    expect(first).toMatchObject({ ok: true, status: "queued" });
    expect(second).toMatchObject({ ok: true, status: "queued" });
    if (!first.ok || !second.ok) throw new Error("expected both enqueues to succeed");
    expect(first.messageId).not.toBe(second.messageId);

    expect(dbCalls.some((c) => c.op === "from" && c.table === "email_send_log")).toBe(false);

    const rpcCalls = dbCalls.filter((c) => c.op === "rpc:enqueue_email_with_intent");
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[0]?.payload).toMatchObject({
      p_idempotency_key: null,
      p_message_id: first.messageId,
      payload: { idempotency_key: first.messageId },
    });
    expect(rpcCalls[1]?.payload).toMatchObject({
      p_idempotency_key: null,
      p_message_id: second.messageId,
      payload: { idempotency_key: second.messageId },
    });
  });

  it("returns 404 invalid for unknown templates", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await enqueueTransactionalEmail({
      templateName: "does-not-exist",
      recipientEmail: "buyer@example.com",
    });

    expect(result).toMatchObject({ ok: false, status: "invalid", httpStatus: 404 });
  });
});

describe("/api/internal/email/transactional/send route", () => {
  const SERVICE_KEY = "test_service_role_key_fixture";

  beforeEach(() => {
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  });

  it("rejects callers without the service-role bearer key", async () => {
    const res = await sendPostHandler()({
      request: new Request("https://satus.sh/api/internal/email/transactional/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer wrong_key",
        },
        body: JSON.stringify({
          templateName: "license-delivery",
          recipientEmail: "buyer@example.com",
        }),
      }),
    });

    expect(res.status).toBe(401);
  });

  it("delegates authorized sends to enqueueTransactionalEmail", async () => {
    const res = await sendPostHandler()({
      request: new Request("https://satus.sh/api/internal/email/transactional/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SERVICE_KEY}`,
        },
        body: JSON.stringify({
          templateName: "license-delivery",
          recipientEmail: "buyer@example.com",
          idempotencyKey: "license-sub_route",
        }),
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, queued: true });
  });

  it("returns 200 email_suppressed when recipient is suppressed", async () => {
    suppressedResult = { data: { id: "sup_3", reason: "complaint" }, error: null };

    const res = await sendPostHandler()({
      request: new Request("https://satus.sh/api/internal/email/transactional/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SERVICE_KEY}`,
        },
        body: JSON.stringify({
          templateName: "license-delivery",
          recipientEmail: "complained@example.com",
        }),
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: false, reason: "email_suppressed" });
  });

  it("returns 200 duplicate when intent already exists", async () => {
    existingIntentResult = {
      data: [{ message_id: "msg_dup", status: "pending" }],
      error: null,
    };

    const res = await sendPostHandler()({
      request: new Request("https://satus.sh/api/internal/email/transactional/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SERVICE_KEY}`,
        },
        body: JSON.stringify({
          templateName: "license-delivery",
          recipientEmail: "buyer@example.com",
          idempotencyKey: "license-live-sub_dup",
        }),
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, queued: false, duplicate: true });
  });

  it("returns 500 when enqueueing fails", async () => {
    rpcResult = { data: null, error: { message: "queue down" } };
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await sendPostHandler()({
      request: new Request("https://satus.sh/api/internal/email/transactional/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SERVICE_KEY}`,
        },
        body: JSON.stringify({
          templateName: "license-delivery",
          recipientEmail: "buyer@example.com",
        }),
      }),
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to enqueue email" });
  });
});

describe("durable intent NULL idempotency_key & rollback SQL (PGlite)", () => {
  it("keeps NULL-key rows distinct/unblocked and supports clean rollback and re-apply", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
            CREATE ROLE service_role;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            CREATE ROLE anon;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
            CREATE ROLE authenticated;
          END IF;
        END $$;

        CREATE TABLE public.email_send_log (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          message_id TEXT,
          template_name TEXT NOT NULL,
          recipient_email TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'suppressed', 'failed', 'bounced', 'complained', 'dlq')),
          error_message TEXT,
          metadata JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        INSERT INTO public.email_send_log (message_id, template_name, recipient_email, status)
        VALUES
          ('pre_pending_1', 'license-delivery', 'a@example.test', 'pending'),
          ('pre_pending_2', 'license-delivery', 'b@example.test', 'pending'),
          ('pre_sent_1', 'license-delivery', 'a@example.test', 'sent'),
          ('pre_sent_2', 'license-delivery', 'b@example.test', 'sent');

        CREATE SCHEMA pgmq;
        CREATE SEQUENCE pgmq.msg_id_seq;
        CREATE FUNCTION pgmq.create(queue_name TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
        BEGIN
          RETURN;
        END;
        $$;
        CREATE FUNCTION pgmq.send(p_queue_name TEXT, p_payload JSONB)
        RETURNS BIGINT LANGUAGE sql AS $$
          SELECT nextval('pgmq.msg_id_seq');
        $$;
      `);

      const upSql = readFileSync(
        resolve(process.cwd(), "supabase/migrations/20261223100000_email_durable_intent.sql"),
        "utf8",
      );
      const downSql = readFileSync(
        resolve(process.cwd(), "supabase/rollbacks/20261223100000_email_durable_intent.down.sql"),
        "utf8",
      );

      await db.exec(upSql);

      // Multiple enqueues with NULL or whitespace idempotency_key all succeed independently.
      const null1 = await db.query<{ enqueued: boolean; existing_message_id: string }>(
        `SELECT enqueued, existing_message_id
         FROM public.enqueue_email_with_intent(
           'transactional_emails', '{"m":1}'::jsonb, 'null_m1', 'license-delivery', 'x@example.test', NULL
         )`,
      );
      const null2 = await db.query<{ enqueued: boolean; existing_message_id: string }>(
        `SELECT enqueued, existing_message_id
         FROM public.enqueue_email_with_intent(
           'transactional_emails', '{"m":2}'::jsonb, 'null_m2', 'license-delivery', 'x@example.test', '   '
         )`,
      );
      expect(null1.rows[0]).toEqual({ enqueued: true, existing_message_id: "null_m1" });
      expect(null2.rows[0]).toEqual({ enqueued: true, existing_message_id: "null_m2" });

      // Multiple 'sent' rows with NULL idempotency_key remain allowed.
      await db.exec(`
        INSERT INTO public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key)
        VALUES
          ('null_m1', 'license-delivery', 'x@example.test', 'sent', NULL),
          ('null_m2', 'license-delivery', 'x@example.test', 'sent', NULL);
      `);

      const nullRows = await db.query<{ count: string }>(
        `SELECT count(*) FROM public.email_send_log WHERE idempotency_key IS NULL`,
      );
      expect(Number(nullRows.rows[0].count)).toBe(8);

      // Rollback removes added function, indexes, and column while preserving all rows.
      await db.exec(downSql);

      const rowsAfterDown = await db.query<{ count: string }>(
        `SELECT count(*) FROM public.email_send_log`,
      );
      expect(Number(rowsAfterDown.rows[0].count)).toBe(8);

      const remainingObjects = await db.query<{ cols: number; idxs: number; fns: number }>(`
        SELECT
          (SELECT count(*)::int FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'email_send_log' AND column_name = 'idempotency_key') AS cols,
          (SELECT count(*)::int FROM pg_indexes
            WHERE schemaname = 'public' AND tablename = 'email_send_log'
              AND indexname IN (
                'idx_email_send_log_idempotency_key',
                'idx_email_send_log_idempotency_pending_unique',
                'idx_email_send_log_idempotency_sent_unique'
              )) AS idxs,
          (SELECT count(*)::int FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = 'enqueue_email_with_intent') AS fns
      `);
      expect(remainingObjects.rows[0]).toEqual({ cols: 0, idxs: 0, fns: 0 });

      // Up migration can be re-applied cleanly over preserved rows.
      await db.exec(upSql);

      const restoredObjects = await db.query<{ cols: number; idxs: number; fns: number }>(`
        SELECT
          (SELECT count(*)::int FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'email_send_log' AND column_name = 'idempotency_key') AS cols,
          (SELECT count(*)::int FROM pg_indexes
            WHERE schemaname = 'public' AND tablename = 'email_send_log'
              AND indexname IN (
                'idx_email_send_log_idempotency_key',
                'idx_email_send_log_idempotency_pending_unique',
                'idx_email_send_log_idempotency_sent_unique'
              )) AS idxs,
          (SELECT count(*)::int FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = 'enqueue_email_with_intent') AS fns
      `);
      expect(restoredObjects.rows[0]).toEqual({ cols: 1, idxs: 3, fns: 1 });
    } finally {
      await db.close();
    }
  });
});
