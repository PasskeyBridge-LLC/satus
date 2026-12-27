import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnqueueTransactionalEmailInput,
  EnqueueTransactionalEmailResult,
} from "@/lib/email-enqueue.server";

type InsertResult = {
  data: Array<{ id: string }> | null;
  error: { code?: string; message: string } | null;
};

let rateLimitResult: { data: number | null; error: unknown } = { data: 1, error: null };
let insertResult: InsertResult = { data: [{ id: "wl_row_1" }], error: null };
const insertedPayloads: unknown[] = [];

const supabaseStub = {
  rpc: vi.fn(async (_fn: string, _args: unknown) => rateLimitResult),
  from: vi.fn((table: string) => {
    if (table !== "waitlist_signups") {
      throw new Error(`unexpected table access in waitlist route: ${table}`);
    }
    return {
      insert: (row: unknown) => {
        insertedPayloads.push(row);
        return {
          select: async (_columns: string) => insertResult,
        };
      },
    };
  }),
};

const enqueueMock = vi.fn<
  (input: EnqueueTransactionalEmailInput) => Promise<EnqueueTransactionalEmailResult>
>(async () => ({
  ok: true,
  status: "queued",
  messageId: "msg_1",
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: supabaseStub,
}));

vi.mock("@/lib/email-enqueue.server", () => ({
  enqueueTransactionalEmail: enqueueMock,
}));

const { Route: WaitlistRoute, waitlistConfirmationIdempotencyKey } = await import("./waitlist");

type PostHandler = (ctx: { request: Request }) => Promise<Response>;
function waitlistPostHandler(): PostHandler {
  const h = (
    WaitlistRoute as unknown as { options?: { server?: { handlers?: { POST?: PostHandler } } } }
  ).options?.server?.handlers?.POST;
  if (!h) throw new Error("waitlist POST handler not registered");
  return h;
}

function makePostRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://satus.sh/api/public/waitlist", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-vercel-forwarded-for": "203.0.113.10",
      "user-agent": "vitest",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const realFetch = globalThis.fetch;

beforeEach(() => {
  rateLimitResult = { data: 1, error: null };
  insertResult = { data: [{ id: "wl_row_1" }], error: null };
  insertedPayloads.length = 0;
  supabaseStub.rpc.mockClear();
  supabaseStub.from.mockClear();
  enqueueMock.mockReset();
  enqueueMock.mockResolvedValue({
    ok: true,
    status: "queued",
    messageId: "msg_1",
  });
  globalThis.fetch = vi.fn(() => {
    throw new Error("waitlist route tests must not perform network fetch");
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe("waitlistConfirmationIdempotencyKey", () => {
  it("is deterministic across case/whitespace, varies by tier, and hides raw email", () => {
    const a = waitlistConfirmationIdempotencyKey("team", "Alice@Example.com");
    const b = waitlistConfirmationIdempotencyKey("team", "  alice@example.com  ");
    const c = waitlistConfirmationIdempotencyKey("pro", "alice@example.com");

    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^waitlist-team-[a-f0-9]{32}$/);
    expect(c).toMatch(/^waitlist-pro-[a-f0-9]{32}$/);
    expect(a).not.toContain("alice@example.com");
  });
});

describe("POST /api/public/waitlist", () => {
  it.each(["", "  ", "bad", "a@b"])("rejects invalid email %j before signup", async (email) => {
    const res = await waitlistPostHandler()({
      request: makePostRequest({ email, tier: "team" }),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).issues.email).toBeDefined();
    expect(insertedPayloads).toHaveLength(0);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("enqueues exactly one confirmation email on a new insert", async () => {
    const res = await waitlistPostHandler()({
      request: makePostRequest({
        email: "NewUser@Example.com",
        tier: "team",
        source: "pricing",
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tier: "team" });
    expect(insertedPayloads).toHaveLength(1);
    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(enqueueMock).toHaveBeenCalledWith({
      templateName: "waitlist-confirmation",
      recipientEmail: "newuser@example.com",
      idempotencyKey: waitlistConfirmationIdempotencyKey("team", "newuser@example.com"),
      templateData: { tier: "team" },
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("enqueues zero emails on duplicate 23505 and returns the identical response as a new signup", async () => {
    const newRes = await waitlistPostHandler()({
      request: makePostRequest({ email: "repeat@example.com", tier: "pro" }),
    });
    const newBody = await newRes.text();
    const newHeaders = Object.fromEntries(newRes.headers.entries());

    enqueueMock.mockClear();
    insertResult = {
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    };

    const dupRes = await waitlistPostHandler()({
      request: makePostRequest({ email: "repeat@example.com", tier: "pro" }),
    });
    const dupBody = await dupRes.text();
    const dupHeaders = Object.fromEntries(dupRes.headers.entries());

    expect(enqueueMock).not.toHaveBeenCalled();
    expect(dupRes.status).toBe(newRes.status);
    expect(dupBody).toBe(newBody);
    expect(dupHeaders).toEqual(newHeaders);
    expect(JSON.parse(dupBody)).toEqual({ ok: true, tier: "pro" });
  });

  it("enqueues zero emails and returns 500 on a non-duplicate insert error", async () => {
    insertResult = {
      data: null,
      error: { code: "08006", message: "connection failure" },
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await waitlistPostHandler()({
      request: makePostRequest({ email: "fail@example.com", tier: "team" }),
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_error" });
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();
  });

  it("enqueues zero emails if insert returns no row without an error", async () => {
    insertResult = { data: [], error: null };

    const res = await waitlistPostHandler()({
      request: makePostRequest({ email: "norow@example.com", tier: "team" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tier: "team" });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("still returns signup success when recipient is suppressed and does not log raw email", async () => {
    enqueueMock.mockResolvedValue({
      ok: false,
      status: "suppressed",
      reason: "email_suppressed",
      suppressionReason: "bounce",
      messageId: "msg_sup",
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const res = await waitlistPostHandler()({
      request: makePostRequest({ email: "bounced@example.com", tier: "team" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tier: "team" });
    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalled();
    for (const call of logSpy.mock.calls) {
      expect(JSON.stringify(call)).not.toContain("bounced@example.com");
    }
  });

  it("still returns signup success when enqueue fails or throws and does not log raw email", async () => {
    enqueueMock.mockResolvedValueOnce({
      ok: false,
      status: "error",
      error: "Failed to enqueue email",
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const resFail = await waitlistPostHandler()({
      request: makePostRequest({ email: "err@example.com", tier: "pro" }),
    });

    expect(resFail.status).toBe(200);
    expect(await resFail.json()).toEqual({ ok: true, tier: "pro" });

    enqueueMock.mockRejectedValueOnce(new Error("pgmq timeout"));
    const resThrow = await waitlistPostHandler()({
      request: makePostRequest({ email: "throw@example.com", tier: "team" }),
    });

    expect(resThrow.status).toBe(200);
    expect(await resThrow.json()).toEqual({ ok: true, tier: "team" });
    expect(errorSpy).toHaveBeenCalledTimes(2);
    for (const call of errorSpy.mock.calls) {
      const serialized = JSON.stringify(call);
      expect(serialized).not.toContain("err@example.com");
      expect(serialized).not.toContain("throw@example.com");
    }
  });
});
