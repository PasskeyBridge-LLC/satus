import { afterEach, describe, expect, it, vi } from "vitest";
import { requestHandler } from "@tanstack/start-server-core";
import { renderErrorPage } from "./lib/error-page";

let mockFetch: (
  request: Request,
  env: unknown,
  ctx: unknown,
) => Promise<Response> | Response = async () => new Response("ok", { status: 200 });

vi.mock("@tanstack/react-start/server-entry", () => ({
  default: {
    fetch: (request: Request, env: unknown, ctx: unknown) => mockFetch(request, env, ctx),
  },
}));

const MACHINE_PATHS = [
  "/api/public/payments/webhook",
  "/api/public/waitlist",
  "/api/internal/email/queue/process",
  "/email/unsubscribe",
  "/email/unsubscribe?token=abc123",
  "/_serverFn/createCheckoutSession",
] as const;

const PAGE_PATHS = ["/", "/pricing", "/unsubscribe", "/blog/some-post", "/api-docs"] as const;

type ServerMiddlewareFn = (ctx: {
  request: Request;
  pathname: string;
  context: Record<string, unknown>;
  next: () => Promise<unknown>;
}) => unknown;

async function runWithStartMiddlewares(
  request: Request,
  terminal: () => Promise<Response>,
): Promise<Response> {
  const { startInstance } = await import("./start");
  const options = await startInstance.getOptions();
  const middlewares = (options.requestMiddleware ?? []).map(
    (mw) => (mw as unknown as { options: { server: ServerMiddlewareFn } }).options.server,
  );
  const pathname = new URL(request.url).pathname;
  const context: Record<string, unknown> = {};

  async function dispatch(index: number): Promise<unknown> {
    if (index === middlewares.length) {
      return await terminal();
    }
    const middleware = middlewares[index]!;
    return await middleware({
      request,
      pathname,
      context,
      next: () => dispatch(index + 1),
    });
  }

  const result = await dispatch(0);
  if (result instanceof Response) return result;
  throw new Error("Expected middleware chain to return a Response");
}

async function loadServer() {
  return (await import("./server")).default;
}

describe("server.ts unhandled error handling", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    vi.unstubAllEnvs();
    mockFetch = async () => new Response("ok", { status: 200 });
  });

  it.each(MACHINE_PATHS)(
    "returns a clean JSON 500 (never branded HTML) for h3 catastrophic errors on %s",
    async (path) => {
      vi.stubEnv("SENTRY_DSN", "");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      mockFetch = async () =>
        new Response(
          JSON.stringify({
            status: 500,
            unhandled: true,
            message: "HTTPError",
            stack: ["Error: secret db password", "    at secret.ts:42:1"],
          }),
          {
            status: 500,
            headers: { "content-type": "application/json; charset=utf-8" },
          },
        );

      const server = await loadServer();
      const response = await server.fetch(new Request(`https://satus.sh${path}`), {}, {});

      expect(errorSpy).toHaveBeenCalled();
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("application/json");
      const rawBody = await response.text();
      expect(rawBody).not.toContain("<!doctype html");
      expect(rawBody).not.toContain("secret db password");
      expect(rawBody).not.toContain("secret.ts:42");
      expect(JSON.parse(rawBody)).toEqual({ error: "Internal server error" });
    },
  );

  it.each(MACHINE_PATHS)(
    "returns a clean JSON 500 without leaking message or stack when handler.fetch throws on %s",
    async (path) => {
      vi.stubEnv("SENTRY_DSN", "");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const boom = new Error("postgres://admin:supersecret@db.internal:5432/prod failed");
      mockFetch = async () => {
        throw boom;
      };

      const server = await loadServer();
      const response = await server.fetch(new Request(`https://satus.sh${path}`), {}, {});

      expect(errorSpy).toHaveBeenCalledWith(boom);
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("application/json");
      const rawBody = await response.text();
      expect(rawBody).not.toContain("<!doctype html");
      expect(rawBody).not.toContain("supersecret");
      expect(rawBody).not.toContain("server.test.ts");
      expect(JSON.parse(rawBody)).toEqual({ error: "Internal server error" });
    },
  );

  it.each(MACHINE_PATHS)(
    "returns a clean JSON 500 end-to-end through start.ts middleware and h3 requestHandler on %s",
    async (path) => {
      vi.stubEnv("SENTRY_DSN", "");
      vi.spyOn(console, "error").mockImplementation(() => {});
      const boom = new Error("internal secret failure: token=sk_live_never_leak");
      const wrapped = requestHandler((request) =>
        runWithStartMiddlewares(request, async () => {
          throw boom;
        }),
      );
      mockFetch = (request) => wrapped(request, undefined);

      const server = await loadServer();
      const response = await server.fetch(new Request(`https://satus.sh${path}`), {}, {});

      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("application/json");
      const rawBody = await response.text();
      expect(rawBody).not.toContain("<!doctype html");
      expect(rawBody).not.toContain("sk_live_never_leak");
      expect(rawBody).not.toContain("internal secret failure");
      expect(rawBody).not.toContain("server.test.ts");
      expect(JSON.parse(rawBody)).toEqual({ error: "Internal server error" });
    },
  );

  it("normalizes TanStack Start non-Error text/plain 500 fallback to JSON 500 on machine endpoints", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const wrapped = requestHandler((request) =>
      runWithStartMiddlewares(request, async () => {
        throw "raw string secret throw";
      }),
    );
    mockFetch = (request) => wrapped(request, undefined);

    const server = await loadServer();
    const response = await server.fetch(
      new Request("https://satus.sh/api/public/waitlist", { method: "POST" }),
      {},
      {},
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    const rawBody = await response.text();
    expect(rawBody).not.toContain("raw string secret throw");
    expect(JSON.parse(rawBody)).toEqual({ error: "Internal server error" });
  });

  it("replaces unexpected 5xx HTML responses on machine endpoints with JSON 500", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetch = async () =>
      new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });

    const server = await loadServer();
    const response = await server.fetch(
      new Request("https://satus.sh/api/public/demo/generate", { method: "POST" }),
      {},
      {},
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Internal server error" });
  });

  it("preserves explicit handler 500 responses and serialized serverFn errors on machine endpoints", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    const server = await loadServer();

    mockFetch = async () =>
      Response.json({ error: "Failed to process unsubscribe" }, { status: 500 });
    const jsonRes = await server.fetch(
      new Request("https://satus.sh/email/unsubscribe", { method: "POST" }),
      {},
      {},
    );
    expect(jsonRes.status).toBe(500);
    expect(await jsonRes.json()).toEqual({ error: "Failed to process unsubscribe" });

    mockFetch = async () => new Response("Handler error", { status: 500 });
    const webhookRes = await server.fetch(
      new Request("https://satus.sh/api/public/payments/webhook", { method: "POST" }),
      {},
      {},
    );
    expect(webhookRes.status).toBe(500);
    expect(await webhookRes.text()).toBe("Handler error");

    mockFetch = async () =>
      new Response(JSON.stringify({ t: 1, s: "Unknown priceId" }), {
        status: 500,
        headers: {
          "content-type": "application/json",
          "x-tss-serialized": "true",
        },
      });
    const fnRes = await server.fetch(
      new Request("https://satus.sh/_serverFn/createCheckoutSession", { method: "POST" }),
      {},
      {},
    );
    expect(fnRes.status).toBe(500);
    expect(fnRes.headers.get("x-tss-serialized")).toBe("true");
    expect(await fnRes.json()).toEqual({ t: 1, s: "Unknown priceId" });
  });

  it.each(PAGE_PATHS)(
    "keeps branded HTML 500 pages for normal page route %s on both catastrophic h3 errors and throws",
    async (path) => {
      vi.stubEnv("SENTRY_DSN", "");
      vi.spyOn(console, "error").mockImplementation(() => {});
      const server = await loadServer();

      mockFetch = async () =>
        new Response(JSON.stringify({ status: 500, unhandled: true, message: "HTTPError" }), {
          status: 500,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      const h3Res = await server.fetch(new Request(`https://satus.sh${path}`), {}, {});
      expect(h3Res.status).toBe(500);
      expect(h3Res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await h3Res.text()).toBe(renderErrorPage());

      mockFetch = async () => {
        throw new Error("render crash");
      };
      const throwRes = await server.fetch(new Request(`https://satus.sh${path}`), {}, {});
      expect(throwRes.status).toBe(500);
      expect(throwRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await throwRes.text()).toBe(renderErrorPage());
    },
  );
});
