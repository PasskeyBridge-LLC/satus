import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentRows = new Set<string>();
const deleteCalls: string[] = [];

type InsertBehavior =
  | { kind: "normal" }
  | { kind: "error"; error: { code?: string; message: string } }
  | { kind: "throw"; error: Error };

type DeleteBehavior =
  | { kind: "normal" }
  | { kind: "error"; error: { code?: string; message: string } }
  | { kind: "throw"; error: Error };

let insertBehavior: InsertBehavior = { kind: "normal" };
let deleteBehavior: DeleteBehavior = { kind: "normal" };

const supabaseAdminStub = {
  from: (table: string) => {
    if (table !== "webhook_alerts_sent") {
      throw new Error(`Unexpected table: ${table}`);
    }
    return {
      insert: async (row: { event_id: string }) => {
        if (insertBehavior.kind === "throw") {
          throw insertBehavior.error;
        }
        if (insertBehavior.kind === "error") {
          return { data: null, error: insertBehavior.error };
        }
        if (sentRows.has(row.event_id)) {
          return {
            data: null,
            error: { code: "23505", message: "duplicate key value violates unique constraint" },
          };
        }
        sentRows.add(row.event_id);
        return { data: null, error: null };
      },
      delete: () => ({
        eq: async (column: string, value: string) => {
          if (column !== "event_id") {
            throw new Error(`Unexpected delete filter column: ${column}`);
          }
          deleteCalls.push(value);
          if (deleteBehavior.kind === "throw") {
            throw deleteBehavior.error;
          }
          if (deleteBehavior.kind === "error") {
            return { data: null, error: deleteBehavior.error };
          }
          sentRows.delete(value);
          return { data: null, error: null };
        },
      }),
    };
  },
};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: supabaseAdminStub,
}));

const { notifyWebhookFailure } = await import("./webhook-alerts.server");

describe("notifyWebhookFailure (F-14 regression)", () => {
  const originalResendKey = process.env.RESEND_API_KEY;
  let fetchMock: ReturnType<typeof vi.fn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sentRows.clear();
    deleteCalls.length = 0;
    insertBehavior = { kind: "normal" };
    deleteBehavior = { kind: "normal" };
    process.env.RESEND_API_KEY = "re_test_key";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    if (originalResendKey === undefined) {
      delete process.env.RESEND_API_KEY;
    } else {
      process.env.RESEND_API_KEY = originalResendKey;
    }
    vi.unstubAllGlobals();
    errorSpy.mockRestore();
  });

  it("releases the claimed dedup key when Resend returns non-2xx so the next retry alerts ops", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("upstream unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

    await notifyWebhookFailure({
      eventId: "evt_resend_503",
      eventType: "checkout.session.completed",
      environment: "live",
      error: new Error("db timeout"),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(deleteCalls).toEqual(["evt_resend_503"]);
    expect(sentRows.has("evt_resend_503")).toBe(false);

    // Stripe retries the same event id -> ops alert succeeds now.
    await notifyWebhookFailure({
      eventId: "evt_resend_503",
      eventType: "checkout.session.completed",
      environment: "live",
      error: new Error("db timeout"),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentRows.has("evt_resend_503")).toBe(true);

    // Further Stripe retry after a successful alert remains deduplicated.
    await notifyWebhookFailure({
      eventId: "evt_resend_503",
      eventType: "checkout.session.completed",
      environment: "live",
      error: new Error("db timeout"),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("releases the claimed dedup key when Resend fetch throws so the next retry alerts ops", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "email_2" }), { status: 200 }));

    await expect(
      notifyWebhookFailure({
        eventId: "evt_resend_throw",
        eventType: "customer.subscription.updated",
        environment: "live",
        error: new Error("unexpected handler crash"),
      }),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(deleteCalls).toEqual(["evt_resend_throw"]);
    expect(sentRows.has("evt_resend_throw")).toBe(false);

    // Next Stripe retry claims the released key and delivers the alert.
    await notifyWebhookFailure({
      eventId: "evt_resend_throw",
      eventType: "customer.subscription.updated",
      environment: "live",
      error: new Error("unexpected handler crash"),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentRows.has("evt_resend_throw")).toBe(true);
  });

  it("retains the dedup key on Resend 2xx and suppresses duplicate retries", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "email_ok" }), { status: 200 }),
    );

    await notifyWebhookFailure({
      eventId: "evt_ok",
      eventType: "invoice.payment_failed",
      environment: "sandbox",
      error: new Error("handler error"),
    });

    await notifyWebhookFailure({
      eventId: "evt_ok",
      eventType: "invoice.payment_failed",
      environment: "sandbox",
      error: new Error("handler error"),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(deleteCalls).toEqual([]);
    expect(sentRows.has("evt_ok")).toBe(true);
  });

  it("never throws if releasing the dedup key fails or throws", async () => {
    deleteBehavior = { kind: "error", error: { code: "08006", message: "db error" } };
    fetchMock.mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));

    await expect(
      notifyWebhookFailure({
        eventId: "evt_release_err",
        eventType: "checkout.session.completed",
        environment: "live",
        error: new Error("boom"),
      }),
    ).resolves.toBeUndefined();
    expect(deleteCalls).toEqual(["evt_release_err"]);

    deleteBehavior = { kind: "throw", error: new Error("socket closed") };
    fetchMock.mockRejectedValueOnce(new Error("resend unreachable"));

    await expect(
      notifyWebhookFailure({
        eventId: "evt_release_throw",
        eventType: "checkout.session.completed",
        environment: "live",
        error: new Error("boom"),
      }),
    ).resolves.toBeUndefined();
    expect(deleteCalls).toEqual(["evt_release_err", "evt_release_throw"]);
  });

  it("does not delete a dedup key it did not claim when claim fails with a non-23505 DB error", async () => {
    insertBehavior = { kind: "error", error: { code: "08006", message: "db down" } };
    fetchMock.mockResolvedValueOnce(new Response("rate limited", { status: 429 }));

    await notifyWebhookFailure({
      eventId: "evt_claim_db_err",
      eventType: "checkout.session.completed",
      environment: "live",
      error: new Error("boom"),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(deleteCalls).toEqual([]);
  });

  it("skips claim and fetch when RESEND_API_KEY is missing", async () => {
    delete process.env.RESEND_API_KEY;

    await notifyWebhookFailure({
      eventId: "evt_no_key",
      eventType: "checkout.session.completed",
      environment: "live",
      error: new Error("boom"),
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(sentRows.size).toBe(0);
    expect(deleteCalls).toEqual([]);
  });
});

const MIGRATIONS_DIR = resolve(process.cwd(), "supabase/migrations");
const ROLLBACKS_DIR = resolve(process.cwd(), "supabase/rollbacks");
const BASELINE_MIGRATION = "20260805102938_retention_rate_limits_alerts_baseline.sql";
const F14_MIGRATION = "20261227101511_schedule_prune_webhook_alerts_sent.sql";
const F14_ROLLBACK = "20261227101511_schedule_prune_webhook_alerts_sent.down.sql";

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

function discoverPruneWebhookAlertsMigrations(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql") && name > BASELINE_MIGRATION)
    .sort()
    .filter((name) => {
      const sql = readFileSync(resolve(MIGRATIONS_DIR, name), "utf8");
      return /\bprune_webhook_alerts_sent\b/i.test(stripSqlComments(sql));
    });
}

function extractWebhookAlertsBaselineSql(): string {
  const baseline = readFileSync(resolve(MIGRATIONS_DIR, BASELINE_MIGRATION), "utf8");
  const start = baseline.indexOf("-- === 20260620135459: webhook alert dedup ===");
  const end = baseline.indexOf("-- === 20260714122912:");
  if (start === -1 || end === -1) {
    throw new Error("Could not locate webhook_alerts_sent section in baseline migration");
  }
  return baseline.slice(start, end);
}

async function createCronDb(): Promise<PGlite> {
  const db = new PGlite();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.role()
    RETURNS TEXT
    LANGUAGE sql
    STABLE
    AS $$
      SELECT current_user::text;
    $$;

    CREATE ROLE anon NOLOGIN NOINHERIT;
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;

    CREATE SCHEMA IF NOT EXISTS cron;
    CREATE TABLE cron.job (
      jobid BIGSERIAL PRIMARY KEY,
      schedule TEXT NOT NULL,
      command TEXT NOT NULL,
      nodename TEXT NOT NULL DEFAULT 'localhost',
      nodeport INTEGER NOT NULL DEFAULT 5432,
      database TEXT NOT NULL DEFAULT 'postgres',
      username TEXT NOT NULL DEFAULT 'postgres',
      active BOOLEAN NOT NULL DEFAULT true,
      jobname TEXT UNIQUE
    );

    CREATE OR REPLACE FUNCTION cron.schedule(p_job_name TEXT, p_schedule TEXT, p_command TEXT)
    RETURNS BIGINT
    LANGUAGE plpgsql
    AS $$
    DECLARE
      v_id BIGINT;
    BEGIN
      INSERT INTO cron.job (jobname, schedule, command, active)
      VALUES (p_job_name, p_schedule, p_command, true)
      ON CONFLICT (jobname) DO UPDATE
        SET schedule = EXCLUDED.schedule,
            command = EXCLUDED.command,
            active = true
      RETURNING jobid INTO v_id;
      RETURN v_id;
    END;
    $$;

    CREATE OR REPLACE FUNCTION cron.unschedule(p_job_name TEXT)
    RETURNS BOOLEAN
    LANGUAGE plpgsql
    AS $$
    DECLARE
      v_deleted INTEGER;
    BEGIN
      DELETE FROM cron.job WHERE jobname = p_job_name;
      GET DIAGNOSTICS v_deleted = ROW_COUNT;
      IF v_deleted = 0 THEN
        RAISE EXCEPTION 'could not find valid entry for job ''%''', p_job_name;
      END IF;
      RETURN true;
    END;
    $$;
  `);

  await db.exec(extractWebhookAlertsBaselineSql());
  return db;
}

describe("prune_webhook_alerts_sent pg_cron migration (F-14 regression)", () => {
  it("schedules prune_webhook_alerts_sent(30) via pg_cron and prunes rows older than 30 days", async () => {
    const db = await createCronDb();
    try {
      const migrations = discoverPruneWebhookAlertsMigrations();
      expect(migrations).toContain(F14_MIGRATION);

      for (const file of migrations) {
        await db.exec(readFileSync(resolve(MIGRATIONS_DIR, file), "utf8"));
      }

      const jobs = await db.query<{
        jobname: string;
        schedule: string;
        command: string;
        active: boolean;
      }>(`SELECT jobname, schedule, command, active FROM cron.job`);

      expect(jobs.rows).toHaveLength(1);
      expect(jobs.rows[0]).toEqual({
        jobname: "prune-webhook-alerts-sent-daily",
        schedule: "10 3 * * *",
        command: "select public.prune_webhook_alerts_sent(30);",
        active: true,
      });

      // Seed one expired row (> 30 days) and one fresh row (< 30 days).
      await db.exec(`
        INSERT INTO public.webhook_alerts_sent (event_id, event_type, environment, error_message, created_at)
        VALUES
          ('evt_old', 'checkout.session.completed', 'live', 'old err', now() - interval '31 days'),
          ('evt_recent', 'checkout.session.completed', 'live', 'recent err', now() - interval '5 days');
      `);

      // Execute the exact command registered in cron.job.
      const pruneResult = await db.query<{ prune_webhook_alerts_sent: number }>(
        jobs.rows[0].command,
      );
      expect(pruneResult.rows[0]?.prune_webhook_alerts_sent).toBe(1);

      const remaining = await db.query<{ event_id: string }>(
        `SELECT event_id FROM public.webhook_alerts_sent ORDER BY event_id`,
      );
      expect(remaining.rows).toEqual([{ event_id: "evt_recent" }]);
    } finally {
      await db.close();
    }
  });

  it("is idempotent and skips scheduling if prune_webhook_alerts_sent is already scheduled", async () => {
    const db = await createCronDb();
    try {
      const upSql = readFileSync(resolve(MIGRATIONS_DIR, F14_MIGRATION), "utf8");

      // Case 1: re-running the forward migration keeps a single job.
      await db.exec(upSql);
      await db.exec(upSql);
      const afterDoubleApply = await db.query<{ jobname: string }>(
        `SELECT jobname FROM cron.job ORDER BY jobname`,
      );
      expect(afterDoubleApply.rows).toEqual([{ jobname: "prune-webhook-alerts-sent-daily" }]);

      // Case 2: an existing active job with a different name already prunes the table.
      await db.exec(`DELETE FROM cron.job;`);
      await db.exec(
        `SELECT cron.schedule('custom-prune-alerts', '30 4 * * *', $cron$SELECT public.prune_webhook_alerts_sent(30);$cron$);`,
      );
      await db.exec(upSql);

      const jobs = await db.query<{ jobname: string }>(
        `SELECT jobname FROM cron.job ORDER BY jobname`,
      );
      expect(jobs.rows).toEqual([{ jobname: "custom-prune-alerts" }]);
    } finally {
      await db.close();
    }
  });

  it("supports idempotent rollback and clean re-application without data loss", async () => {
    const db = await createCronDb();
    try {
      const upSql = readFileSync(resolve(MIGRATIONS_DIR, F14_MIGRATION), "utf8");
      const downSql = readFileSync(resolve(ROLLBACKS_DIR, F14_ROLLBACK), "utf8");

      await db.exec(`
        INSERT INTO public.webhook_alerts_sent (event_id, event_type, environment, error_message)
        VALUES ('evt_keep', 'checkout.session.completed', 'live', 'err');
      `);

      await db.exec(upSql);
      expect((await db.query(`SELECT jobname FROM cron.job`)).rows).toHaveLength(1);

      // Rollback removes the job and is safe to run twice.
      await db.exec(downSql);
      await db.exec(downSql);
      expect((await db.query(`SELECT jobname FROM cron.job`)).rows).toHaveLength(0);

      // Existing rows and the prune function remain intact.
      const rows = await db.query<{ event_id: string }>(
        `SELECT event_id FROM public.webhook_alerts_sent`,
      );
      expect(rows.rows).toEqual([{ event_id: "evt_keep" }]);

      // Forward migration can be re-applied cleanly.
      await db.exec(upSql);
      expect((await db.query(`SELECT jobname FROM cron.job`)).rows).toHaveLength(1);
    } finally {
      await db.close();
    }
  });
});
