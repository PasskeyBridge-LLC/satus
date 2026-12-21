import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Stripe } from "@stripe/stripe-js";

const loadStripeMock = vi.fn<() => Promise<Stripe | null>>();

vi.mock("@stripe/stripe-js", () => ({
  loadStripe: (...args: unknown[]) => loadStripeMock(...(args as [])),
}));

vi.mock("@/lib/payments.functions", () => ({
  createCheckoutSession: vi.fn(),
}));

const { getStripe } = await import("@/lib/stripe");
const { loadEmbeddedCheckout, SESSION_FAILED_MESSAGE, STRIPE_UNAVAILABLE_MESSAGE } =
  await import("@/lib/checkout-loader");
const {
  CheckoutErrorBoundary,
  CheckoutErrorFallback,
  CheckoutLoadingFallback,
  StripeEmbeddedCheckout,
} = await import("./StripeEmbeddedCheckout");

const fakeStripe = { createEmbeddedCheckoutPage: vi.fn() } as unknown as Stripe;

beforeEach(() => {
  loadStripeMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("StripeEmbeddedCheckout SSR and fallback UI", () => {
  it("renders a loading fallback during SSR without crashing when VITE_PAYMENTS_CLIENT_TOKEN is unset", () => {
    vi.stubEnv("VITE_PAYMENTS_CLIENT_TOKEN", "");

    const html = renderToStaticMarkup(
      React.createElement(StripeEmbeddedCheckout, { priceId: "satus_pro_monthly" }),
    );

    expect(html).toContain('id="checkout"');
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading checkout");
  });

  it("renders a visible error message, Retry button, and support@satus.sh link in CheckoutErrorFallback", () => {
    const html = renderToStaticMarkup(
      React.createElement(CheckoutErrorFallback, {
        message: SESSION_FAILED_MESSAGE,
        onRetry: () => {},
      }),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain(SESSION_FAILED_MESSAGE);
    expect(html).toContain("<button");
    expect(html).toContain("retry");
    expect(html).toContain("mailto:support@satus.sh");
    expect(html).toContain("support@satus.sh");
  });

  it("renders CheckoutLoadingFallback with status semantics", () => {
    const html = renderToStaticMarkup(React.createElement(CheckoutLoadingFallback));
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading checkout");
  });

  it("CheckoutErrorBoundary transitions to error UI on render failure and resets on retry", () => {
    const onRetry = vi.fn();
    expect(CheckoutErrorBoundary.getDerivedStateFromError()).toEqual({ hasError: true });

    const boundary = new CheckoutErrorBoundary({
      onRetry,
      children: React.createElement("div", null, "ok"),
    });
    boundary.state = { hasError: true };

    const rendered = boundary.render();
    const html = renderToStaticMarkup(rendered as React.ReactElement);
    expect(html).toContain('role="alert"');
    expect(html).toContain("retry");
    expect(html).toContain("mailto:support@satus.sh");

    const setStateSpy = vi.spyOn(boundary, "setState").mockImplementation((next) => {
      if (typeof next === "object" && next !== null) {
        boundary.state = { ...boundary.state, ...next };
      }
    });
    const fallbackEl = rendered as React.ReactElement<{ onRetry: () => void }>;
    fallbackEl.props.onRetry();

    expect(setStateSpy).toHaveBeenCalledWith({ hasError: false });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("loadEmbeddedCheckout", () => {
  it("returns stripe_unavailable when getStripe throws synchronously (missing token)", async () => {
    const createSessionFn = vi.fn();
    const result = await loadEmbeddedCheckout(
      { priceId: "satus_pro_monthly" },
      {
        getStripeFn: () => {
          throw new Error("VITE_PAYMENTS_CLIENT_TOKEN is not set");
        },
        createSessionFn,
      },
    );

    expect(result).toEqual({
      status: "error",
      reason: "stripe_unavailable",
      message: STRIPE_UNAVAILABLE_MESSAGE,
    });
    expect(createSessionFn).not.toHaveBeenCalled();
  });

  it("returns stripe_unavailable when loadStripe resolves to null", async () => {
    const createSessionFn = vi.fn();
    const result = await loadEmbeddedCheckout(
      { priceId: "satus_pro_monthly" },
      {
        getStripeFn: async () => null,
        createSessionFn,
      },
    );

    expect(result).toEqual({
      status: "error",
      reason: "stripe_unavailable",
      message: STRIPE_UNAVAILABLE_MESSAGE,
    });
    expect(createSessionFn).not.toHaveBeenCalled();
  });

  it("returns session_failed when createCheckoutSession rejects", async () => {
    const result = await loadEmbeddedCheckout(
      { priceId: "satus_pro_monthly", quantity: 1 },
      {
        getStripeFn: async () => fakeStripe,
        getEnvironmentFn: () => "sandbox",
        createSessionFn: async () => {
          throw new Error("Stripe 500");
        },
      },
    );

    expect(result).toEqual({
      status: "error",
      reason: "session_failed",
      message: SESSION_FAILED_MESSAGE,
    });
  });

  it("returns session_failed when createCheckoutSession returns null", async () => {
    const result = await loadEmbeddedCheckout(
      { priceId: "satus_pro_monthly" },
      {
        getStripeFn: async () => fakeStripe,
        getEnvironmentFn: () => "live",
        createSessionFn: async () => null,
      },
    );

    expect(result).toEqual({
      status: "error",
      reason: "session_failed",
      message: SESSION_FAILED_MESSAGE,
    });
  });

  it("returns ready with stripe and clientSecret without sending returnUrl", async () => {
    const createSessionFn = vi.fn(async () => "cs_live_secret_123");
    const result = await loadEmbeddedCheckout(
      { priceId: "satus_pro_yearly", quantity: 1 },
      {
        getStripeFn: async () => fakeStripe,
        getEnvironmentFn: () => "live",
        createSessionFn,
      },
    );

    expect(result).toEqual({
      status: "ready",
      stripe: fakeStripe,
      clientSecret: "cs_live_secret_123",
    });
    expect(createSessionFn).toHaveBeenCalledWith({
      data: {
        priceId: "satus_pro_yearly",
        quantity: 1,
        environment: "live",
      },
    });
  });
});

describe("getStripe retry caching", () => {
  it("clears the cached promise if loadStripe resolves to null so retry can succeed", async () => {
    vi.stubEnv("VITE_PAYMENTS_CLIENT_TOKEN", "pk_test_retry_fixture");
    loadStripeMock.mockResolvedValueOnce(null).mockResolvedValueOnce(fakeStripe);

    expect(await getStripe()).toBeNull();
    expect(await getStripe()).toBe(fakeStripe);
    // Subsequent call after success reuses the cached promise.
    expect(await getStripe()).toBe(fakeStripe);
    expect(loadStripeMock).toHaveBeenCalledTimes(2);
  });
});
