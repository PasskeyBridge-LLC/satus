/**
 * End-to-end durability tests for one-license-delivery-email-per-(subscription, environment).
 *
 * Unlike `webhook.test.ts` (which mocks `enqueueTransactionalEmail`), this file wires the
 * real `handleCheckoutCompleted`, real `enqueueTransactionalEmail`, and real queue processor
 * together against a stateful in-memory database/pgmq stub, plus runs the actual SQL
 * migration in PGlite to verify PostgreSQL partial unique indexes and transaction rollback.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebhookFailureArgs } from "@/lib/webhook-alerts.server";

type LicenseRow = {
  license_key: string;
  email: string;
  stripe_customer_id: string;
  stripe_subscription_id: string;
  plan: string;
  status: string;
  environment: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  revoked_at: string | null;
};

type SendLogRow = {
  id: string;
  message_id: string | null;
  template_name: string;
  recipient_email: string;
  status: string;
  idempotency_key: string | null;
  error_message?: string | null;
};

type QueueMessage = {
  msg_id: number;
  message: Record<string, unknown>;
};

const state = {
  licenses: new Map<string, LicenseRow>(),
  sendLog: [] as SendLogRow[],
  suppressed: new Map<string, { id: string; email: string; reason: string }>(),
  tokens: new Map<string, { token: string; used_at: string | null }>(),
  queue: [] as QueueMessage[],
  nextMsgId: 1,
  failNextEnqueueRpc: false,
  failSuppressionLookup: false,
  failNextDeleteEmail: false,
  failNextSentLogInsert: false,
  alertCalls: [] as WebhookFailureArgs[],
  delayIntentCheckMs: 0,
};

function resetState() {
  state.licenses.clear();
  state.sendLog.length = 0;
  state.suppressed.clear();
  state.tokens.clear();
  state.queue.length = 0;
  state.nextMsgId = 1;
  state.failNextEnqueueRpc = false;
  state.failSuppressionLookup = false;
  state.failNextDeleteEmail = false;
  state.failNextSentLogInsert = false;
  state.alertCalls.length = 0;
  state.delayIntentCheckMs = 0;
}

function makeSupabaseStub() {
  return {
    from: (table: string) => {
      const eqFilters: Array<[string, unknown]> = [];
      const inFilters: Array<[string, unknown[]]> = [];
      let limitCount: number | null = null;
      let pendingUpdate: Record<string, unknown> | undefined;

      const filterRows = <T extends Record<string, unknown>>(rows: T[]): T[] => {
        const matched = rows.filter(
          (row) =>
            eqFilters.every(([col, val]) => row[col] === val) &&
            inFilters.every(([col, vals]) => vals.includes(row[col])),
        );
        return limitCount === null ? matched : matched.slice(0, limitCount);
      };

      const readRows = (): Record<string, unknown>[] => {
        if (table === "licenses") return [...state.licenses.values()];
        if (table === "email_send_log") return state.sendLog;
        if (table === "suppressed_emails") return [...state.suppressed.values()];
        if (table === "email_unsubscribe_tokens") {
          return [...state.tokens.entries()].map(([email, row]) => ({ email, ...row }));
        }
        return [];
      };

      const query = {
        select: () => query,
        eq: (col: string, val: unknown) => {
          eqFilters.push([col, val]);
          return query;
        },
        in: (col: string, vals: unknown[]) => {
          inFilters.push([col, vals]);
          return query;
        },
        limit: (n: number) => {
          limitCount = n;
          return query;
        },
        single: async () => {
          if (table === "email_send_state") return { data: null, error: null };
          const rows = filterRows(readRows());
          if (rows.length !== 1) return { data: null, error: { message: "Row not found" } };
          return { data: rows[0], error: null };
        },
        maybeSingle: async () => {
          if (table === "suppressed_emails" && state.failSuppressionLookup) {
            return { data: null, error: { message: "suppression DB unavailable" } };
          }
          const rows = filterRows(readRows());
          return { data: rows[0] ?? null, error: null };
        },
        upsert: async (row: Record<string, unknown>, options?: { ignoreDuplicates?: boolean }) => {
          if (table === "licenses") {
            const key = `${String(row.environment)}:${String(row.stripe_subscription_id)}`;
            if (!options?.ignoreDuplicates || !state.licenses.has(key)) {
              state.licenses.set(key, { ...(row as unknown as LicenseRow) });
            }
          } else if (table === "email_unsubscribe_tokens") {
            const email = String(row.email);
            if (!options?.ignoreDuplicates || !state.tokens.has(email)) {
              state.tokens.set(email, { token: String(row.token), used_at: null });
            }
          }
          return { error: null };
        },
        insert: async (row: Record<string, unknown>) => {
          if (table === "email_send_log") {
            const status = String(row.status);
            if (status === "sent" && state.failNextSentLogInsert) {
              state.failNextSentLogInsert = false;
              return { error: { message: "transient email_send_log write error" } };
            }
            const idempotencyKey =
              typeof row.idempotency_key === "string" ? row.idempotency_key : null;
            const messageId = typeof row.message_id === "string" ? row.message_id : null;
            // Enforce partial unique indexes from migrations.
            if (
              status === "sent" &&
              messageId &&
              state.sendLog.some((r) => r.status === "sent" && r.message_id === messageId)
            ) {
              return { error: { code: "23505", message: "duplicate message_id sent" } };
            }
            if (
              status === "sent" &&
              idempotencyKey &&
              state.sendLog.some((r) => r.status === "sent" && r.idempotency_key === idempotencyKey)
            ) {
              return { error: { code: "23505", message: "duplicate idempotency_key sent" } };
            }
            if (
              status === "pending" &&
              idempotencyKey &&
              state.sendLog.some(
                (r) => r.status === "pending" && r.idempotency_key === idempotencyKey,
              )
            ) {
              return { error: { code: "23505", message: "duplicate idempotency_key pending" } };
            }
            state.sendLog.push({
              id: `log_${state.sendLog.length + 1}`,
              message_id: messageId,
              template_name: String(row.template_name),
              recipient_email: String(row.recipient_email),
              status,
              idempotency_key: idempotencyKey,
              error_message: typeof row.error_message === "string" ? row.error_message : null,
            });
          }
          return { error: null };
        },
        update: (values: Record<string, unknown>) => {
          pendingUpdate = values;
          return query;
        },
        then: async (resolvePromise: (result: { data?: unknown; error: null }) => void) => {
          if (pendingUpdate) {
            for (const row of filterRows(readRows())) {
              Object.assign(row, pendingUpdate);
            }
            resolvePromise({ error: null });
            return;
          }
          if (table === "email_send_log" && state.delayIntentCheckMs > 0) {
            await new Promise((r) => setTimeout(r, state.delayIntentCheckMs));
          }
          resolvePromise({ data: filterRows(readRows()), error: null });
        },
      };
      return query;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "enqueue_email_with_intent") {
        // Atomic Postgres RPC semantics: if pgmq.send fails, nothing is committed.
        if (state.failNextEnqueueRpc) {
          state.failNextEnqueueRpc = false;
          return { data: null, error: { message: "pgmq unavailable" } };
        }
        const rawKey = typeof args.p_idempotency_key === "string" ? args.p_idempotency_key : null;
        const key = rawKey?.trim() || null;
        if (key) {
          const existing = state.sendLog.find(
            (r) => r.idempotency_key === key && (r.status === "pending" || r.status === "sent"),
          );
          if (existing) {
            return {
              data: [
                {
                  enqueued: false,
                  queue_msg_id: null,
                  existing_message_id: existing.message_id,
                },
              ],
              error: null,
            };
          }
        }
        const messageId = String(args.p_message_id);
        state.sendLog.push({
          id: `log_${state.sendLog.length + 1}`,
          message_id: messageId,
          template_name: String(args.p_template_name),
          recipient_email: String(args.p_recipient_email),
          status: "pending",
          idempotency_key: key,
        });
        const msgId = state.nextMsgId++;
        state.queue.push({ msg_id: msgId, message: args.payload as Record<string, unknown> });
        return {
          data: [{ enqueued: true, queue_msg_id: msgId, existing_message_id: messageId }],
          error: null,
        };
      }

      if (name === "read_email_batch") {
        return {
          data: args.queue_name === "transactional_emails" ? [...state.queue] : [],
          error: null,
        };
      }

      if (name === "delete_email") {
        if (state.failNextDeleteEmail) {
          state.failNextDeleteEmail = false;
          return { data: false, error: { message: "delete_email failed" } };
        }
        const idx = state.queue.findIndex((m) => m.msg_id === args.message_id);
        if (idx >= 0) state.queue.splice(idx, 1);
        return { data: true, error: null };
      }

      return { data: null, error: null };
    },
  };
}

const supabaseStub = makeSupabaseStub();

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: supabaseStub }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => supabaseStub }));
vi.mock("@/lib/webhook-alerts.server", () => ({
  notifyWebhookFailure: (args: WebhookFailureArgs) => {
    state.alertCalls.push(args);
    return Promise.resolve();
  },
}));
vi.mock("@/lib/stripe.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stripe.server")>();
  return {
    ...actual,
    createStripeClient: () => ({
      subscriptions: {
        retrieve: (id: string) =>
          Promise.resolve({
            id,
            status: "active",
            cancel_at_period_end: false,
            metadata: { source: "satus.sh" },
            items: {
              data: [
                {
                  current_period_end: 4070908800,
                  price: {
                    id: "price_satus",
                    lookup_key: "satus_pro_monthly",
                    product: { id: "prod_satus", name: "satus.sh — Pro" },
                  },
                },
              ],
            },
          }),
      },
    }),
  };
});

const { handleCheckoutCompleted } = await import("./webhook");
const { Route: QueueProcessRoute } = await import("../../internal/email/queue/process");

type QueueHandler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => Promise<Response>;

const SERVICE_KEY = "fixture-service-role-key";

async function runQueueProcessor() {
  const post = (
    QueueProcessRoute as unknown as {
      options: { server: { handlers: { POST: QueueHandler } } };
    }
  ).options.server.handlers.POST;
  const res = await post({
    request: new Request("http://localhost/api/internal/email/queue/process", {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE_KEY}` },
    }),
    params: {},
  });
  expect(res.status).toBe(200);
  return res.json() as Promise<{ processed: number }>;
}

function checkoutSession(subscriptionId = "sub_durable_1", email = "buyer@example.test") {
  return {
    id: `cs_${subscriptionId}`,
    mode: "subscription",
    subscription: subscriptionId,
    customer: "cus_durable_1",
    customer_details: { email },
    metadata: { source: "satus.sh" },
  } as never;
}

describe("durable license-delivery intent (webhook -> enqueue -> queue processor)", () => {
  let resendSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetState();
    vi.stubEnv("RESEND_API_KEY", "re_fixture_key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("PUBLIC_SITE_URL", "https://satus.sh");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    resendSpy = vi.fn((url: string) => {
      if (url !== "https://api.resend.com/emails") {
        throw new Error(`Unexpected fetch to ${url}`);
      }
      return Promise.resolve(Response.json({ id: `re_${resendSpy.mock.calls.length}` }));
    });
    vi.stubGlobal("fetch", resendSpy);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("enqueues and sends once across Stripe webhook replays (before and after dispatch)", async () => {
    const session = checkoutSession("sub_replay_1");

    await handleCheckoutCompleted(session, "live", "evt_1");
    expect(state.queue).toHaveLength(1);

    // Replay while still queued (pending)
    await handleCheckoutCompleted(session, "live", "evt_2");
    expect(state.queue).toHaveLength(1);

    // Dispatch the queued message
    expect(await runQueueProcessor()).toEqual({ processed: 1 });
    expect(resendSpy).toHaveBeenCalledTimes(1);
    expect(state.queue).toHaveLength(0);

    // Replay days later even if the address was subsequently added to suppressed_emails
    state.suppressed.set("buyer@example.test", {
      id: "sup_later",
      email: "buyer@example.test",
      reason: "bounce",
    });
    await handleCheckoutCompleted(session, "live", "evt_3");

    expect(state.queue).toHaveLength(0);
    expect(state.alertCalls).toHaveLength(0);
    expect(await runQueueProcessor()).toEqual({ processed: 0 });
    expect(resendSpy).toHaveBeenCalledTimes(1);
  });

  it("enqueues once across concurrent duplicate webhook deliveries", async () => {
    // Delay the early intent read slightly so both concurrent callers pass it
    // and race into the atomic enqueue_email_with_intent RPC.
    state.delayIntentCheckMs = 10;
    const session = checkoutSession("sub_concurrent_1");

    await Promise.all([
      handleCheckoutCompleted(session, "live", "evt_c1"),
      handleCheckoutCompleted(session, "live", "evt_c2"),
    ]);

    expect(state.licenses.size).toBe(1);
    expect(state.queue).toHaveLength(1);
    expect(state.sendLog.filter((r) => r.status === "pending")).toHaveLength(1);

    expect(await runQueueProcessor()).toEqual({ processed: 1 });
    expect(resendSpy).toHaveBeenCalledTimes(1);
  });

  it("retries cleanly after an enqueue failure and enqueues once total", async () => {
    state.failNextEnqueueRpc = true;
    const session = checkoutSession("sub_retry_after_fail");

    await expect(handleCheckoutCompleted(session, "live", "evt_fail_1")).rejects.toThrow(
      /license-delivery email enqueue failed/,
    );
    expect(state.queue).toHaveLength(0);
    expect(state.sendLog.filter((r) => r.status === "pending")).toHaveLength(0);
    const keyAfterFirstAttempt = state.licenses.get("live:sub_retry_after_fail")?.license_key;
    expect(keyAfterFirstAttempt).toMatch(/^satus_live_[a-f0-9]{32}$/);

    // Stripe retries the webhook
    await handleCheckoutCompleted(session, "live", "evt_fail_2");
    expect(state.licenses.get("live:sub_retry_after_fail")?.license_key).toBe(keyAfterFirstAttempt);
    expect(state.queue).toHaveLength(1);

    expect(await runQueueProcessor()).toEqual({ processed: 1 });
    expect(resendSpy).toHaveBeenCalledTimes(1);
  });

  it("does not double-send on processor retry after delete failure or log failure", async () => {
    const session = checkoutSession("sub_proc_retry");
    await handleCheckoutCompleted(session, "live", "evt_pr_1");

    // Case 1: send succeeds and logs 'sent', but delete_email fails -> next run skips resend.
    state.failNextDeleteEmail = true;
    expect(await runQueueProcessor()).toEqual({ processed: 1 });
    expect(state.queue).toHaveLength(1);
    expect(await runQueueProcessor()).toEqual({ processed: 0 });
    expect(resendSpy).toHaveBeenCalledTimes(1);
    expect(state.queue).toHaveLength(0);

    // Case 2: manual/DLQ replay with a brand-new message_id for the same subscription
    state.queue.push({
      msg_id: 999,
      message: {
        message_id: "msg_dlq_replay",
        idempotency_key: "license-live-sub_proc_retry",
        to: "buyer@example.test",
        from: "satus <noreply@mail.satus.sh>",
        subject: "Your satus.sh license key",
        html: "<p>key</p>",
        text: `satus activate ${state.licenses.get("live:sub_proc_retry")?.license_key}`,
        label: "license-delivery",
        queued_at: new Date().toISOString(),
      },
    });
    expect(await runQueueProcessor()).toEqual({ processed: 0 });
    expect(resendSpy).toHaveBeenCalledTimes(1);
    expect(state.queue).toHaveLength(0);
  });

  it("still blocks webhook replays if sending succeeded but writing the sent log row failed", async () => {
    const session = checkoutSession("sub_log_fail");
    await handleCheckoutCompleted(session, "live", "evt_lf_1");

    state.failNextSentLogInsert = true;
    expect(await runQueueProcessor()).toEqual({ processed: 1 });
    expect(resendSpy).toHaveBeenCalledTimes(1);
    expect(state.queue).toHaveLength(0);

    // Durable 'pending' intent still prevents a webhook replay from re-enqueueing.
    await handleCheckoutCompleted(session, "live", "evt_lf_2");
    expect(state.queue).toHaveLength(0);
    expect(resendSpy).toHaveBeenCalledTimes(1);
  });

  it("never sends a license-delivery email for a revoked license", async () => {
    const session = checkoutSession("sub_revoked_1");
    await handleCheckoutCompleted(session, "live", "evt_rev_1");
    expect(state.queue).toHaveLength(1);

    // Revoke before the queue processor dispatches
    const license = state.licenses.get("live:sub_revoked_1")!;
    license.revoked_at = "2026-12-23T00:00:00.000Z";

    expect(await runQueueProcessor()).toEqual({ processed: 0 });
    expect(resendSpy).not.toHaveBeenCalled();
    expect(state.queue).toHaveLength(0);

    // Checkout replay after revocation also enqueues nothing
    await handleCheckoutCompleted(session, "live", "evt_rev_2");
    expect(state.queue).toHaveLength(0);
    expect(resendSpy).not.toHaveBeenCalled();
  });

  it("does not send to a suppressed recipient, alerts ops, and fails closed on lookup error", async () => {
    // 1. Fail-closed on suppression DB error
    state.failSuppressionLookup = true;
    await expect(
      handleCheckoutCompleted(checkoutSession("sub_sup_err"), "live", "evt_sup_err"),
    ).rejects.toThrow(/license-delivery email enqueue failed/);
    expect(state.queue).toHaveLength(0);
    expect(resendSpy).not.toHaveBeenCalled();

    // 2. Bounced recipient: not enqueued, not sent, ops alerted
    state.failSuppressionLookup = false;
    state.suppressed.set("bounced@example.test", {
      id: "sup_bounce",
      email: "bounced@example.test",
      reason: "bounce",
    });
    await handleCheckoutCompleted(
      checkoutSession("sub_sup_bounce", "bounced@example.test"),
      "live",
      "evt_sup_bounce",
    );
    expect(state.queue).toHaveLength(0);
    expect(resendSpy).not.toHaveBeenCalled();
    expect(state.alertCalls).toHaveLength(1);
    expect(state.alertCalls[0]).toMatchObject({
      eventId: "evt_sup_bounce:license-email-suppressed",
      eventType: "checkout.session.completed:license-email-suppressed",
      environment: "live",
    });
  });

  it("scopes durable intent by (subscription, environment)", async () => {
    await handleCheckoutCompleted(checkoutSession("sub_same_id"), "sandbox", "evt_sbx");
    await handleCheckoutCompleted(checkoutSession("sub_same_id"), "live", "evt_live");

    expect(state.queue).toHaveLength(2);
    expect(state.queue.map((m) => m.message.idempotency_key)).toEqual([
      "license-sandbox-sub_same_id",
      "license-live-sub_same_id",
    ]);
  });
});

describe("Email intent migrations (PGlite)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = new PGlite();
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

        -- Pre-existing rows with NULL idempotency_key must remain valid.
        INSERT INTO public.email_send_log (message_id, template_name, recipient_email, status)
        VALUES
          ('legacy_1', 'license-delivery', 'a@example.test', 'pending'),
          ('legacy_2', 'license-delivery', 'b@example.test', 'pending'),
          ('legacy_3', 'license-delivery', 'a@example.test', 'sent'),
          ('legacy_4', 'license-delivery', 'b@example.test', 'sent');

        CREATE SCHEMA pgmq;
        CREATE TABLE pgmq.messages (
          msg_id BIGSERIAL PRIMARY KEY,
          queue_name TEXT NOT NULL,
          payload JSONB NOT NULL
        );
        CREATE TABLE pgmq.fail_flag (should_fail BOOLEAN NOT NULL DEFAULT FALSE);
        INSERT INTO pgmq.fail_flag (should_fail) VALUES (FALSE);

        CREATE FUNCTION pgmq.delete(p_queue TEXT, p_id BIGINT)
        RETURNS BOOLEAN LANGUAGE plpgsql AS $$
        BEGIN
          DELETE FROM pgmq.messages WHERE queue_name = p_queue AND msg_id = p_id;
          RETURN FOUND;
        END;
        $$;

        CREATE FUNCTION pgmq.create(queue_name TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
        BEGIN
          RETURN;
        END;
        $$;

        CREATE FUNCTION pgmq.send(p_queue_name TEXT, p_payload JSONB)
        RETURNS BIGINT LANGUAGE plpgsql AS $$
        DECLARE
          v_fail BOOLEAN;
          v_id BIGINT;
        BEGIN
          SELECT should_fail INTO v_fail FROM pgmq.fail_flag LIMIT 1;
          IF v_fail THEN
            RAISE EXCEPTION 'simulated pgmq.send failure';
          END IF;
          INSERT INTO pgmq.messages (queue_name, payload)
          VALUES (p_queue_name, p_payload)
          RETURNING msg_id INTO v_id;
          RETURN v_id;
        END;
        $$;
      `);

    const migrationPath = resolve(
      process.cwd(),
      "supabase/migrations/20261223100000_email_durable_intent.sql",
    );
    const migrationSql = readFileSync(migrationPath, "utf8");
    await db.exec(migrationSql);

    await db.exec(`
      CREATE VIEW pgmq.q_transactional_emails AS
        SELECT payload AS message FROM pgmq.messages WHERE queue_name = 'transactional_emails';
      CREATE VIEW pgmq.q_transactional_emails_dlq AS
        SELECT payload AS message FROM pgmq.messages WHERE queue_name = 'transactional_emails_dlq';
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  it("enforces partial unique indexes and rolls back pending intent when pgmq.send fails", async () => {
    // 1. Failed pgmq.send rolls back the pending intent row completely.
    await db.exec(`UPDATE pgmq.fail_flag SET should_fail = TRUE;`);
    await expect(
      db.query(
        `SELECT * FROM public.enqueue_email_with_intent(
            'transactional_emails',
            '{"message_id":"m1"}'::jsonb,
            'm1',
            'license-delivery',
            'buyer@example.test',
            'license-live-sub_sql_1'
          )`,
      ),
    ).rejects.toThrow(/simulated pgmq\.send failure/);

    const afterFailPending = await db.query<{ count: string }>(
      `SELECT count(*) FROM public.email_send_log WHERE idempotency_key = 'license-live-sub_sql_1'`,
    );
    expect(Number(afterFailPending.rows[0].count)).toBe(0);

    // 2. Retry succeeds and enqueues once.
    await db.exec(`UPDATE pgmq.fail_flag SET should_fail = FALSE;`);
    const first = await db.query<{
      enqueued: boolean;
      queue_msg_id: number | null;
      existing_message_id: string | null;
    }>(
      `SELECT * FROM public.enqueue_email_with_intent(
          'transactional_emails',
          '{"message_id":"m2"}'::jsonb,
          'm2',
          'license-delivery',
          'buyer@example.test',
          'license-live-sub_sql_1'
        )`,
    );
    expect(first.rows[0]).toMatchObject({
      enqueued: true,
      existing_message_id: "m2",
    });

    // 3. Replay with same (subscription, environment) key is skipped without enqueueing.
    const replay = await db.query<{
      enqueued: boolean;
      queue_msg_id: number | null;
      existing_message_id: string | null;
    }>(
      `SELECT * FROM public.enqueue_email_with_intent(
          'transactional_emails',
          '{"message_id":"m3"}'::jsonb,
          'm3',
          'license-delivery',
          'buyer@example.test',
          'license-live-sub_sql_1'
        )`,
    );
    expect(replay.rows[0]).toEqual({
      enqueued: false,
      queue_msg_id: null,
      existing_message_id: "m2",
    });

    // 4. Different environment with same subscription id enqueues independently.
    const sandbox = await db.query<{ enqueued: boolean }>(
      `SELECT * FROM public.enqueue_email_with_intent(
          'transactional_emails',
          '{"message_id":"m4"}'::jsonb,
          'm4',
          'license-delivery',
          'buyer@example.test',
          'license-sandbox-sub_sql_1'
        )`,
    );
    expect(sandbox.rows[0].enqueued).toBe(true);

    const queueCount = await db.query<{ count: string }>(`SELECT count(*) FROM pgmq.messages`);
    expect(Number(queueCount.rows[0].count)).toBe(2);

    // 5. Partial unique index allows one 'sent' alongside 'pending', and rejects a second 'sent'.
    await db.exec(`
        INSERT INTO public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key)
        VALUES ('m2', 'license-delivery', 'buyer@example.test', 'sent', 'license-live-sub_sql_1');
      `);
    await expect(
      db.exec(`
          INSERT INTO public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key)
          VALUES ('m5', 'license-delivery', 'buyer@example.test', 'sent', 'license-live-sub_sql_1');
        `),
    ).rejects.toThrow(/idx_email_send_log_idempotency_sent_unique|duplicate key/);
  });

  it("releases only dead-lettered intents and preserves sent and active deduplication", async () => {
    const up = readFileSync(
      "supabase/migrations/20261227091322_release_dead_letter_email_intent.sql",
      "utf8",
    );
    const down = readFileSync(
      "supabase/rollbacks/20261227091322_release_dead_letter_email_intent.down.sql",
      "utf8",
    );
    const enqueue = async (id: string, key: string) => {
      const result = await db.query(
        `SELECT enqueued, existing_message_id FROM public.enqueue_email_with_intent(
          'transactional_emails', jsonb_build_object('message_id', $1::text), $1,
          'license-delivery', 'buyer@example.test', $2
        )`,
        [id, key],
      );
      return result.rows[0];
    };
    const move = (id: string) =>
      db.query(
        `SELECT public.move_to_dlq(queue_name, 'transactional_emails_dlq', msg_id, payload)
         FROM pgmq.messages WHERE payload->>'message_id' = $1`,
        [id],
      );

    // The old worker logged the attempt even when the move failed.
    await db.exec(down);
    await enqueue("old", "old-key");
    await enqueue("active", "active-key");
    await db.exec(`
      INSERT INTO public.email_send_log (message_id, template_name, recipient_email, status)
      VALUES ('old', 'license-delivery', 'buyer@example.test', 'dlq'),
             ('active', 'license-delivery', 'buyer@example.test', 'dlq');
    `);
    await move("old");
    await db.exec(up);
    expect(await enqueue("old-retry", "old-key")).toMatchObject({ enqueued: true });
    expect(await enqueue("duplicate", "active-key")).toEqual({
      enqueued: false,
      existing_message_id: "active",
    });

    await db.exec("UPDATE pgmq.fail_flag SET should_fail = TRUE");
    await expect(move("active")).rejects.toThrow("simulated pgmq.send failure");
    expect(await enqueue("duplicate", "active-key")).toMatchObject({ enqueued: false });
    await db.exec("UPDATE pgmq.fail_flag SET should_fail = FALSE");
    const original = await db.query<{ msg_id: number }>(
      "SELECT msg_id FROM pgmq.messages WHERE payload->>'message_id' = 'active'",
    );
    await move("active");
    expect(await enqueue("replacement", "active-key")).toMatchObject({ enqueued: true });

    // A stale worker cannot release the replacement or create a second dead letter.
    await db.query(
      `SELECT public.move_to_dlq(
        'transactional_emails', 'transactional_emails_dlq', $1, '{"message_id":"active"}'
      )`,
      [original.rows[0].msg_id],
    );
    expect(await enqueue("duplicate", "active-key")).toEqual({
      enqueued: false,
      existing_message_id: "replacement",
    });
    expect((await db.query("SELECT * FROM pgmq.q_transactional_emails_dlq")).rows).toHaveLength(2);

    await db.exec(`
      INSERT INTO public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key)
      VALUES ('replacement', 'license-delivery', 'buyer@example.test', 'sent', 'active-key');
    `);
    await move("replacement");
    expect(
      (await db.query("SELECT status FROM public.email_send_log WHERE message_id = 'replacement'"))
        .rows,
    ).toEqual(expect.arrayContaining([{ status: "sent" }, { status: "dlq" }]));
    expect(await enqueue("duplicate", "active-key")).toEqual({
      enqueued: false,
      existing_message_id: "replacement",
    });
    await db.exec(down);
    await db.exec(up);
    expect(await enqueue("duplicate", "old-key")).toEqual({
      enqueued: false,
      existing_message_id: "old-retry",
    });
  });
});
