import { createStart, createMiddleware } from "@tanstack/react-start";

import { runSentryMiddleware } from "./instrument.server";
import { renderErrorPage } from "./lib/error-page";
import { isMachineEndpoint } from "./lib/machine-endpoints";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";

const errorMiddleware = createMiddleware().server(async ({ next, pathname }) => {
  /* Machine endpoints opt out of the HTML error page: their callers are
   * browsers calling APIs/serverFns, the CLI, Postgres (pg_net), Resend,
   * and Stripe, all of which expect a JSON error body rather than a
   * rendered HTML 500. Unhandled throws propagate to src/server.ts, which
   * returns a generic JSON 500 without leaking internal error details. */
  if (isMachineEndpoint(pathname)) {
    return await next();
  }

  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

/* Sentry's global middlewares, loaded only when SENTRY_DSN is set. Without
 * a DSN these just call next() and the SDK is never imported. */
const sentryRequestMiddleware = createMiddleware().server((ctx) =>
  runSentryMiddleware("request", ctx),
);
const sentryFunctionMiddleware = createMiddleware({ type: "function" }).server((ctx) =>
  runSentryMiddleware("function", ctx),
);

export const startInstance = createStart(() => ({
  // TanStack Start wraps requestMiddleware outer-to-inner (index 0 outermost):
  // errorMiddleware sits outside sentryRequestMiddleware so Sentry captures
  // and rethrows unhandled route errors before errorMiddleware turns them into
  // a branded HTML 500 response.
  requestMiddleware: [errorMiddleware, sentryRequestMiddleware],
  // attachSupabaseAuth forwards the user's bearer token on every serverFn
  // RPC. No protected serverFns ship in v1, but the middleware is harmless
  // and keeps any future requireSupabaseAuth route working out of the box.
  functionMiddleware: [sentryFunctionMiddleware, attachSupabaseAuth],
}));
