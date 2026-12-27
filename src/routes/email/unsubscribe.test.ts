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

type RouteHandler = (ctx: { request: Request }) => Promise<Response>;

function unsubscribeGetHandler(): RouteHandler {
  const handler = (
    Route as unknown as { options?: { server?: { handlers?: { GET?: RouteHandler } } } }
  ).options?.server?.handlers?.GET;
  if (!handler) throw new Error("unsubscribe GET handler not registered");
  return handler;
}

function unsubscribePostHandler(): RouteHandler {
  const handler = (
    Route as unknown as { options?: { server?: { handlers?: { POST?: RouteHandler } } } }
  ).options?.server?.handlers?.POST;
  if (!handler) throw new Error("unsubscribe POST handler not registered");
  return handler;
}

function createMockSupabase(initial: {
  tokens: TokenRow[];
  suppressed?: SuppressedRow[];
  suppressError?: { message: string } | null;
  updateError?: { message: string } | null;
}) {
  const tokens = new Map<string, TokenRow>(initial.tokens.map((row) => [row.token, { ...row }]));
  const suppressed = new Map<string, SuppressedRow>(
    (initial.suppressed ?? []).map((row) => [row.email, { ...row }]),
  );
  const upsertCalls: Array<{ row: SuppressedRow; options?: UpsertOptions }> = [];
  const operations: string[] = [];
  let suppressError: { message: string } | null = initial.suppressError ?? null;
  let updateError: { message: string } | null = initial.updateError ?? null;

  const from = (table: string) => {
    if (table === "email_unsubscribe_tokens") {
      return {
        select: () => ({
          eq: (col: string, val: string) => ({
            maybeSingle: async () => {
              operations.push("tokens.select");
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
                  operations.push("tokens.update");
                  if (col !== "token" || isCol !== "used_at" || isVal !== null) {
                    throw new Error("unexpected token update filter");
                  }
                  if (updateError) {
                    return { data: null, error: updateError };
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
          operations.push("suppressed.upsert");
          upsertCalls.push({ row: { ...row }, options: options ? { ...options } : undefined });
          if (suppressError) {
            return { error: suppressError };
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

  return {
    client: { from },
    tokens,
    suppressed,
    upsertCalls,
    operations,
    setSuppressError: (err: { message: string } | null) => {
      suppressError = err;
    },
    setUpdateError: (err: { message: string } | null) => {
      updateError = err;
    },
  };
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
    expect(mock.tokens.get("tok_err")?.used_at).toBeNull();
  });

  it("suppresses before marking the token used so a transient DB failure allows retry to succeed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const mock = createMockSupabase({
      tokens: [{ token: "tok_retry", email: "Retry@Example.com", used_at: null }],
      suppressError: { message: "transient outage" },
    });
    createClient.mockReturnValue(mock.client);

    // First attempt fails transiently while writing suppressed_emails
    const firstRes = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_retry", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      }),
    });

    expect(firstRes.status).toBe(500);
    expect(await firstRes.json()).toEqual({ error: "Failed to process unsubscribe" });
    expect(mock.tokens.get("tok_retry")?.used_at).toBeNull();
    expect(mock.suppressed.has("retry@example.com")).toBe(false);

    // Retry after DB recovers must succeed and suppress the address
    mock.setSuppressError(null);
    const retryRes = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_retry", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      }),
    });

    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toEqual({ success: true });
    expect(mock.suppressed.get("retry@example.com")).toEqual({
      email: "retry@example.com",
      reason: "unsubscribe",
    });
    expect(mock.tokens.get("tok_retry")?.used_at).toEqual(expect.any(String));
    expect(mock.operations).toEqual([
      "tokens.select",
      "suppressed.upsert",
      "tokens.select",
      "suppressed.upsert",
      "tokens.update",
    ]);

    // Subsequent replay after completed unsubscribe reports already_unsubscribed
    const replayRes = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_retry", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      }),
    });

    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toEqual({ success: false, reason: "already_unsubscribed" });
    expect(mock.suppressed.get("retry@example.com")).toEqual({
      email: "retry@example.com",
      reason: "unsubscribe",
    });
  });

  it("keeps suppression intact and succeeds on retry if marking used_at fails transiently", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const mock = createMockSupabase({
      tokens: [{ token: "tok_upd_err", email: "upd@example.com", used_at: null }],
      updateError: { message: "update timeout" },
    });
    createClient.mockReturnValue(mock.client);

    const firstRes = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "tok_upd_err" }),
      }),
    });

    expect(firstRes.status).toBe(500);
    expect(mock.suppressed.get("upd@example.com")).toEqual({
      email: "upd@example.com",
      reason: "unsubscribe",
    });
    expect(mock.tokens.get("tok_upd_err")?.used_at).toBeNull();

    mock.setUpdateError(null);
    const retryRes = await unsubscribePostHandler()({
      request: new Request("https://satus.sh/email/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "tok_upd_err" }),
      }),
    });

    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toEqual({ success: true });
    expect(mock.tokens.get("tok_upd_err")?.used_at).toEqual(expect.any(String));
  });
});

describe("GET /email/unsubscribe", () => {
  it("redirects browser HTML navigations to /unsubscribe?token=... without mutating state", async () => {
    const mock = createMockSupabase({
      tokens: [{ token: "tok_browser", email: "user@example.com", used_at: null }],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribeGetHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_browser", {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      }),
    });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/unsubscribe?token=tok_browser");
    expect(res.headers.get("vary")).toContain("Accept");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(createClient).not.toHaveBeenCalled();
    expect(mock.tokens.get("tok_browser")?.used_at).toBeNull();
    expect(mock.suppressed.size).toBe(0);
  });

  it("redirects browser HTML navigations without a token to /unsubscribe", async () => {
    const res = await unsubscribeGetHandler()({
      request: new Request("https://satus.sh/email/unsubscribe", {
        method: "GET",
        headers: { Accept: "text/html,application/xhtml+xml" },
      }),
    });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/unsubscribe");
    expect(res.headers.get("vary")).toContain("Accept");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("redirects Sec-Fetch-Dest: document navigations to /unsubscribe?token=...", async () => {
    const res = await unsubscribeGetHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_doc+1", {
        method: "GET",
        headers: { "Sec-Fetch-Dest": "document" },
      }),
    });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/unsubscribe?token=tok_doc%201");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("returns JSON validation for API fetches and does not consume the token", async () => {
    const mock = createMockSupabase({
      tokens: [{ token: "tok_api", email: "api@example.com", used_at: null }],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribeGetHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_api", {
        method: "GET",
        headers: { Accept: "application/json" },
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("vary")).toContain("Accept");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ valid: true });
    expect(mock.operations).toEqual(["tokens.select"]);
    expect(mock.tokens.get("tok_api")?.used_at).toBeNull();
    expect(mock.suppressed.size).toBe(0);
  });

  it("keeps JSON validation for default Accept: */* fetches", async () => {
    const mock = createMockSupabase({
      tokens: [{ token: "tok_star", email: "star@example.com", used_at: null }],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribeGetHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_star", {
        method: "GET",
        headers: { Accept: "*/*" },
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ valid: true });
    expect(mock.tokens.get("tok_star")?.used_at).toBeNull();
  });

  it("reports already_unsubscribed for a previously used token on JSON GET", async () => {
    const mock = createMockSupabase({
      tokens: [
        { token: "tok_used", email: "used@example.com", used_at: "2026-12-26T00:00:00.000Z" },
      ],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribeGetHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_used", {
        method: "GET",
        headers: { Accept: "application/json" },
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ valid: false, reason: "already_unsubscribed" });
  });

  it("respects Accept quality weights when application/json is preferred over text/html", async () => {
    const mock = createMockSupabase({
      tokens: [{ token: "tok_q", email: "q@example.com", used_at: null }],
    });
    createClient.mockReturnValue(mock.client);

    const res = await unsubscribeGetHandler()({
      request: new Request("https://satus.sh/email/unsubscribe?token=tok_q", {
        method: "GET",
        headers: { Accept: "application/json, text/html;q=0.5" },
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ valid: true });
    expect(mock.tokens.get("tok_q")?.used_at).toBeNull();
  });
});
