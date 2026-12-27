import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const MIGRATIONS_DIR = resolve(process.cwd(), "supabase/migrations");
const BASELINE_MIGRATION = "20260805102629_waitlist_signups_baseline.sql";
const F13_MIGRATION = "20261227025841_revoke_waitlist_anon_insert.sql";
const F13_ROLLBACK = resolve(
  process.cwd(),
  "supabase/rollbacks/20261227025841_revoke_waitlist_anon_insert.down.sql",
);

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

function discoverWaitlistMigrations(): string[] {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql") && name >= BASELINE_MIGRATION)
    .sort();

  return files.filter((name) => {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, name), "utf8");
    return /\bwaitlist_signups\b/i.test(stripSqlComments(sql));
  });
}

async function createWaitlistDb(): Promise<PGlite> {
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

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;

    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT ALL ON TABLES TO anon, authenticated, service_role;
  `);

  const migrationFiles = discoverWaitlistMigrations();
  expect(migrationFiles).toContain(BASELINE_MIGRATION);

  for (const file of migrationFiles) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), "utf8");
    await db.exec(sql);
  }

  return db;
}

async function attemptDirectInsertAsRole(
  db: PGlite,
  role: "anon" | "authenticated",
  email: string,
  tier: "pro" | "team" = "team",
): Promise<void> {
  // No RETURNING clause: matches PostgREST default `Prefer: return=minimal`,
  // which only evaluates INSERT privileges/policies (not SELECT).
  await db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE ${role};`);
    await tx.query(
      `INSERT INTO public.waitlist_signups (email, tier, source, user_agent, ip_hash)
       VALUES ($1, $2::public.waitlist_tier, $3, $4, $5)`,
      [email, tier, "pricing", "vitest", "hash_123"],
    );
  });
}

async function insertAsServiceRole(
  db: PGlite,
  email: string,
  tier: "pro" | "team" = "team",
): Promise<Array<{ id: string; email: string; tier: string }>> {
  return db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE service_role;`);
    const result = await tx.query<{ id: string; email: string; tier: string }>(
      `INSERT INTO public.waitlist_signups (email, tier, source, user_agent, ip_hash)
       VALUES ($1, $2::public.waitlist_tier, $3, $4, $5)
       RETURNING id, email, tier`,
      [email, tier, "pricing", "vitest", "hash_123"],
    );
    return result.rows;
  });
}

describe("public.waitlist_signups RLS and privileges (F-13 regression)", () => {
  it("blocks direct anon inserts", async () => {
    const db = await createWaitlistDb();
    try {
      await expect(
        attemptDirectInsertAsRole(db, "anon", "attacker-anon@example.com"),
      ).rejects.toThrow(/permission denied|row-level security/i);

      const rows = await db.query<{ count: string }>(
        `SELECT count(*) FROM public.waitlist_signups`,
      );
      expect(Number(rows.rows[0].count)).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("blocks direct authenticated inserts", async () => {
    const db = await createWaitlistDb();
    try {
      await expect(
        attemptDirectInsertAsRole(db, "authenticated", "attacker-auth@example.com"),
      ).rejects.toThrow(/permission denied|row-level security/i);

      const rows = await db.query<{ count: string }>(
        `SELECT count(*) FROM public.waitlist_signups`,
      );
      expect(Number(rows.rows[0].count)).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("denies anon and authenticated at the RLS policy layer even if table INSERT were granted", async () => {
    const db = await createWaitlistDb();
    try {
      const rls = await db.query<{ relrowsecurity: boolean }>(`
        SELECT c.relrowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'waitlist_signups'
      `);
      expect(rls.rows[0]?.relrowsecurity).toBe(true);

      const publicPolicies = await db.query<{ policyname: string; cmd: string; roles: string[] }>(`
        SELECT policyname, cmd, roles
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'waitlist_signups'
          AND roles && ARRAY['anon', 'authenticated', 'public']::name[]
      `);
      expect(publicPolicies.rows).toEqual([]);

      // Even if a table-level GRANT INSERT were ever restored, RLS still rejects
      // both anon and authenticated inserts.
      await db.exec(`GRANT INSERT ON TABLE public.waitlist_signups TO anon, authenticated;`);

      await expect(attemptDirectInsertAsRole(db, "anon", "rls-anon@example.com")).rejects.toThrow(
        /row-level security/i,
      );
      await expect(
        attemptDirectInsertAsRole(db, "authenticated", "rls-auth@example.com"),
      ).rejects.toThrow(/row-level security/i);
    } finally {
      await db.close();
    }
  });

  it("keeps service_role inserts working for /api/public/waitlist (with trigger and dedup)", async () => {
    const db = await createWaitlistDb();
    try {
      // Verify normal service_role insert + RETURNING id (used by waitlist.ts).
      const inserted = await insertAsServiceRole(db, "Legit@Example.com", "team");
      expect(inserted).toHaveLength(1);
      expect(inserted[0].id).toBeTruthy();
      expect(inserted[0].email).toBe("legit@example.com");
      expect(inserted[0].tier).toBe("team");

      // Verify duplicate (email, tier) still triggers 23505 for route idempotency.
      await expect(insertAsServiceRole(db, "legit@example.com", "team")).rejects.toThrow(
        /duplicate key value violates unique constraint/i,
      );

      // Verify the explicit RLS policy also permits service_role without BYPASSRLS.
      await db.exec(`ALTER ROLE service_role NOBYPASSRLS;`);
      const second = await insertAsServiceRole(db, "second@example.com", "pro");
      expect(second).toHaveLength(1);
      expect(second[0].email).toBe("second@example.com");
      expect(second[0].tier).toBe("pro");
    } finally {
      await db.close();
    }
  });

  it("supports manual rollback and clean re-application without data loss", async () => {
    const db = await createWaitlistDb();
    try {
      await insertAsServiceRole(db, "existing@example.com", "team");

      const downSql = readFileSync(F13_ROLLBACK, "utf8");
      const upSql = readFileSync(resolve(MIGRATIONS_DIR, F13_MIGRATION), "utf8");

      await db.exec(downSql);

      const afterDown = await db.query<{ count: string }>(
        `SELECT count(*) FROM public.waitlist_signups`,
      );
      expect(Number(afterDown.rows[0].count)).toBe(1);

      await db.exec(upSql);

      const afterReapply = await db.query<{ count: string }>(
        `SELECT count(*) FROM public.waitlist_signups`,
      );
      expect(Number(afterReapply.rows[0].count)).toBe(1);

      await expect(
        attemptDirectInsertAsRole(db, "anon", "after-reapply@example.com"),
      ).rejects.toThrow(/permission denied|row-level security/i);
      await expect(
        attemptDirectInsertAsRole(db, "authenticated", "after-reapply@example.com"),
      ).rejects.toThrow(/permission denied|row-level security/i);
    } finally {
      await db.close();
    }
  });
});
