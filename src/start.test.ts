import { afterEach, describe, expect, it, vi } from "vitest";
import { renderErrorPage } from "./lib/error-page";

const sdkLoaded = vi.fn();
const initSentry = vi.fn();
const captureException = vi.fn();
const flush = vi.fn(async () => true);
const httpIntegration = vi.fn((options: unknown) => ({ name: "Http", options }));

vi.mock("@sentry/tanstackstart-react", () => {
  sdkLoaded();
  return { captureException, flush, httpIntegration };
});

vi.mock("./lib/sentry", () => ({ initSentry }));

type ServerMiddlewareFn = (ctx: {
  request: Request;
  pathname: string;
  context: Record<string, unknown>;
  next: () => Promise<unknown>;
}) => unknown;

/**
 * Mirrors TanStack Start's `executeMiddleware` composition order:
 * index 0 is the outermost wrapper, index N-1 is the innermost wrapper
 * around the terminal route handler.
 */
async function runRequestMiddlewareChain(
  middlewares: ServerMiddlewareFn[],
  pathname: string,
  terminal: () => Promise<Response>,
): Promise<Response> {
  const request = new Request(`https://satus.sh${pathname}`);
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

async function loadRequestMiddlewares(): Promise<ServerMiddlewareFn[]> {
  const { startInstance } = await import("./start");
  const options = await startInstance.getOptions();
  const list = options.requestMiddleware ?? [];
  return list.map(
    (mw) => (mw as unknown as { options: { server: ServerMiddlewareFn } }).options.server,
  );
}

describe("startInstance requestMiddleware ordering", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("captures unhandled route errors in Sentry before errorMiddleware returns the branded 500 HTML page", async () => {
    vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.us.sentry.io/1");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const middlewares = await loadRequestMiddlewares();
    const boom = new Error("unhandled route failure");

    const response = await runRequestMiddlewareChain(middlewares, "/pricing", async () => {
      throw boom;
    });

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(boom, {
      mechanism: {
        type: "auto.middleware.tanstackstart.request",
        handled: false,
      },
    });
    expect(errorSpy).toHaveBeenCalledWith(boom);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toBe(renderErrorPage());
  });

  it("captures and rethrows unhandled errors on /api/internal/ routes without rendering HTML", async () => {
    vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.us.sentry.io/1");
    const middlewares = await loadRequestMiddlewares();
    const boom = new Error("internal cron failure");

    await expect(
      runRequestMiddlewareChain(middlewares, "/api/internal/email/queue/process", async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(boom, {
      mechanism: {
        type: "auto.middleware.tanstackstart.request",
        handled: false,
      },
    });
  });

  it.each([
    "/api/public/payments/webhook",
    "/api/public/waitlist",
    "/email/unsubscribe",
    "/_serverFn/createCheckoutSession",
  ])(
    "captures and rethrows unhandled errors on machine endpoint %s without rendering HTML",
    async (pathname) => {
      vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.us.sentry.io/1");
      const middlewares = await loadRequestMiddlewares();
      const boom = new Error(`machine endpoint failure on ${pathname}`);

      await expect(
        runRequestMiddlewareChain(middlewares, pathname, async () => {
          throw boom;
        }),
      ).rejects.toBe(boom);

      expect(captureException).toHaveBeenCalledTimes(1);
      expect(captureException).toHaveBeenCalledWith(boom, {
        mechanism: {
          type: "auto.middleware.tanstackstart.request",
          handled: false,
        },
      });
    },
  );

  it("still renders the branded 500 HTML page for the human /unsubscribe route", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const middlewares = await loadRequestMiddlewares();
    const boom = new Error("unsubscribe page render boom");

    const response = await runRequestMiddlewareChain(middlewares, "/unsubscribe", async () => {
      throw boom;
    });

    expect(errorSpy).toHaveBeenCalledWith(boom);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toBe(renderErrorPage());
  });

  it("captures and rethrows errors with statusCode instead of turning them into a 500 page", async () => {
    vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.us.sentry.io/1");
    const middlewares = await loadRequestMiddlewares();
    const httpError = Object.assign(new Error("not found"), { statusCode: 404 });

    await expect(
      runRequestMiddlewareChain(middlewares, "/missing", async () => {
        throw httpError;
      }),
    ).rejects.toBe(httpError);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(httpError, {
      mechanism: {
        type: "auto.middleware.tanstackstart.request",
        handled: false,
      },
    });
  });

  it("passes successful responses through without reporting to Sentry", async () => {
    vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.us.sentry.io/1");
    const middlewares = await loadRequestMiddlewares();

    const response = await runRequestMiddlewareChain(middlewares, "/pricing", async () => {
      return new Response("ok", { status: 200 });
    });

    expect(captureException).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
  });

  it("still returns the branded 500 HTML page without loading Sentry when SENTRY_DSN is empty", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const middlewares = await loadRequestMiddlewares();
    const boom = new Error("route boom without sentry");

    const response = await runRequestMiddlewareChain(middlewares, "/pricing", async () => {
      throw boom;
    });

    expect(sdkLoaded).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(boom);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toBe(renderErrorPage());
  });
});
