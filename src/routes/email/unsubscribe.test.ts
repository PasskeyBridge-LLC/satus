import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "./unsubscribe";

const { createClient } = vi.hoisted(() => ({
  createClient: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient }));

type TokenRow = {
  token: string;
  email: string;
  used_at: string | null;
};

type SuppressedRow = {
  email: string;
  reason: "unsubscribe" | "bounce" | "complaint";
  metadata?: Record<string, unknown>;
  created_at?: string;
};

type UpsertOptions = {
  onConflict?: string;
  ignoreDuplicates?: boolean;
};

type PostHandler = (ctx: { request: Request }) => Promise<Response>;

function unsubscribePostHandler(): PostHandler {
  const handler = (
    Route as unknown as { options?: { server?: { handlers?: { POST?: PostHandler } } } }
  ).options?.server?.handlers?.POST;
  if (!handler) throw new Error("unsubscribe POST handler not registered");
  return handler;
}

function createMockSupabase(initial: {
  tokens: TokenRow[];
  suppressed?: SuppressedRow[];
  suppressError?: { message: string } | null;
}) {
  const tokens = new Map<string, TokenRow>(initial.tokens.map((row) => [row.token, { ...row }]));
  const suppressed = new Map<string, SuppressedRow>(
    (initial.suppressed ?? []).map((row) => [row.email, { ...row }]),
  );
  const upsertCalls: Array<{ row: SuppressedRow; options?: UpsertOptions }> = [];

  const from = (table: string) => {
    if (table === "email_unsubscribe_tokens") {
      return {
        select: () => ({
          eq: (col: string, val: string) => ({
            maybeSingle: async () => {
              if (col !== "token") throw new Error(`unexpected eq column: ${col}`);
              const row = tokens.get(val);
              return { data: row ? { ...row } : null, error: null };
            },
          }),
        }),
        update: (patch: { used_at: string }) => ({
          eq: (col: string, val: string) => ({
            is: (isCol: string, isVal: null) => ({
              select: () => ({
                maybeSingle: async () => {
                  if (col !== "token" || isCol !== "used_at" || isVal !== null) {
                    throw new Error("unexpected token update filter");
                  }
                  const row = tokens.get(val);
                  if (!row || row.used_at !== null) {
                    return { data: null, error: null };
                  }
                  row.used_at = patch.used_at;
                  return { data: { ...row }, error: null };
                },
              }),
            }),
          }),
        }),
      };
    }

    if (table === "suppressed_emails") {
      return {
        upsert: async (row: SuppressedRow, options?: UpsertOptions) => {
          upsertCalls.push({ row: { ...row }, options: options ? { ...options } : undefined });
          if (initial.suppressError) {
            return { error: initial.suppressError };
          }
          // Model PostgREST upsert behavior on UNIQUE(email):
          // - default (ignoreDuplicates !== true): ON CONFLICT (email) DO UPDATE
          // - ignoreDuplicates: true: ON CONFLICT (email) DO NOTHING
          const existing = suppressed.get(row.email);
          if (existing && options?.onConflict === "email" && options?.ignoreDuplicates === true) {
            return { error: null };
          }
          suppressed.set(row.email, { ...row });
          return { error: null };
        },
      };
    }

    throw new Error(`unexpected table access: ${table}`);
  };

  return { client: { from }, tokens, suppressed, upsertCalls };
}

beforeEach(() => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test_service_role_key");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  createClient.mockReset();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /email/unsubscribe", () => {
  it("inserts an 'unsubscribe' suppression row when none exists", async () => {
    const mock = createMockSupabase({
      tokens: [{ token: "tok_new", email: "NewUser@Example.com", used_at: null }],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "tok_new" }),
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(mock.suppressed.get("newuser@example.com")).toEqual({
      email: "newuser@example.com",
      reason: "unsubscribe",
    });
    expect(mock.tokens.get("tok_new")?.used_at).toEqual(expect.any(String));
  });

  it("preserves an existing 'bounce' suppression row and still succeeds", async () => {
    const existingBounce: SuppressedRow = {
      email: "bounced@example.com",
      reason: "bounce",
      metadata: { source: "resend", event_type: "email.bounced" },
    };
    const mock = createMockSupabase({
      tokens: [{ token: "tok_bounce", email: "Bounced@Example.com", used_at: null }],
      suppressed: [existingBounce],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "tok_bounce" }),
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(mock.suppressed.get("bounced@example.com")).toEqual(existingBounce);
    expect(mock.upsertCalls).toEqual([
      {
        row: { email: "bounced@example.com", reason: "unsubscribe" },
        options: { onConflict: "email", ignoreDuplicates: true },
      },
    ]);
  });

  it("preserves an existing 'complaint' suppression row on RFC 8058 one-click unsubscribe", async () => {
    const existingComplaint: SuppressedRow = {
      email: "complained@example.com",
      reason: "complaint",
      metadata: { source: "resend", event_type: "email.complained" },
    };
    const mock = createMockSupabase({
      tokens: [{ token: "tok_complaint", email: "complained@example.com", used_at: null }],
      suppressed: [existingComplaint],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_complaint", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(mock.suppressed.get("complained@example.com")).toEqual(existingComplaint);
    expect(mock.upsertCalls).toEqual([
      {
        row: { email: "complained@example.com", reason: "unsubscribe" },
        options: { onConflict: "email", ignoreDuplicates: true },
      },
    ]);
  });

  it("leaves an existing 'unsubscribe' suppression row untouched and succeeds", async () => {
    const existingUnsub: SuppressedRow = {
      email: "unsub@example.com",
      reason: "unsubscribe",
      created_at: "2026-01-01T00:00:00Z",
    };
    const mock = createMockSupabase({
      tokens: [{ token: "tok_unsub", email: "unsub@example.com", used_at: null }],
      suppressed: [existingUnsub],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "tok_unsub" }),
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(mock.suppressed.get("unsub@example.com")).toEqual(existingUnsub);
  });

  it("returns 500 when writing to suppressed_emails fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const mock = createMockSupabase({
      tokens: [{ token: "tok_err", email: "err@example.com", used_at: null }],
      suppressError: { message: "db unavailable" },
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "tok_err" }),
      }),
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to process unsubscribe" });
  });
});
