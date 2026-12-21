/**
 * Tests for `assertStripeEnvironment` and `createCheckoutSession`.
 *
 * The browser tells the server which Stripe environment to use. That value is
 * client input, so a production (pk_live_) build must refuse "sandbox" and a
 * preview (pk_test_) build must refuse "live". Before this check, production
 * satus.sh accepted environment: "sandbox" and opened a cs_test_ session.
 *
 * The publishable keys here are fixtures. Nothing talks to Stripe.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pricesList = vi.fn();
const sessionsCreate = vi.fn();

vi.mock("@/lib/stripe.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stripe.server")>();
  return {
    ...actual,
    createStripeClient: (env: string) => {
      createdFor.push(env);
      return {
        prices: { list: pricesList },
        checkout: { sessions: { create: sessionsCreate } },
      };
    },
  };
});

const createdFor: string[] = [];

// createServerFn needs the Start server runtime. Stand in a minimal builder
// that runs the input validator and then the handler, as the server does.
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: ((d: unknown) => unknown) | undefined;
    const builder = {
      inputValidator(fn: (d: unknown) => unknown) {
        validate = fn;
        return builder;
      },
      handler(fn: (ctx: { data: unknown }) => Promise<unknown>) {
        return async (opts: { data: unknown }) =>
          fn({ data: validate ? validate(opts.data) : opts.data });
      },
    };
    return builder;
  },
}));

import { assertStripeEnvironment, configuredStripeEnvironment } from "./stripe.server";
import { createCheckoutSession } from "./payments.functions";

const LIVE_PK = "pk_live_fixture";
const SANDBOX_PK = "pk_test_fixture";

const originalProcessToken = process.env.VITE_PAYMENTS_CLIENT_TOKEN;

function configureBuild(token: string | undefined) {
  vi.stubEnv("VITE_PAYMENTS_CLIENT_TOKEN", token ?? "");
  if (token === undefined) delete process.env.VITE_PAYMENTS_CLIENT_TOKEN;
  else process.env.VITE_PAYMENTS_CLIENT_TOKEN = token;
}

beforeEach(() => {
  createdFor.length = 0;
  pricesList.mockReset().mockResolvedValue({ data: [{ id: "price_fixture", type: "recurring" }] });
  sessionsCreate.mockReset().mockResolvedValue({ client_secret: "cs_fixture_secret" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (originalProcessToken === undefined) delete process.env.VITE_PAYMENTS_CLIENT_TOKEN;
  else process.env.VITE_PAYMENTS_CLIENT_TOKEN = originalProcessToken;
});

type CheckoutInput = {
  priceId: string;
  quantity?: number;
  returnUrl?: string;
  environment: string;
};

// Server functions are callable directly on the server in tests.
const checkout = createCheckoutSession as unknown as (opts: {
  data: CheckoutInput;
}) => Promise<string | null>;

function input(environment: string, extra: Partial<CheckoutInput> = {}): { data: CheckoutInput } {
  return {
    data: {
      priceId: "satus_pro_monthly",
      environment,
      ...extra,
    },
  };
}

describe("configuredStripeEnvironment", () => {
  it("is live for a pk_live_ build", () => {
    configureBuild(LIVE_PK);
    expect(configuredStripeEnvironment()).toBe("live");
  });
  it("is sandbox for a pk_test_ build", () => {
    configureBuild(SANDBOX_PK);
    expect(configuredStripeEnvironment()).toBe("sandbox");
  });
  it("is null when no publishable key is configured", () => {
    configureBuild(undefined);
    expect(configuredStripeEnvironment()).toBeNull();
  });
});

describe("assertStripeEnvironment", () => {
  it("production/live build rejects sandbox", () => {
    configureBuild(LIVE_PK);
    expect(() => assertStripeEnvironment("sandbox")).toThrow(/mismatch/);
  });
  it("production/live build allows live", () => {
    configureBuild(LIVE_PK);
    expect(assertStripeEnvironment("live")).toBe("live");
  });
  it("preview/sandbox build rejects live", () => {
    configureBuild(SANDBOX_PK);
    expect(() => assertStripeEnvironment("live")).toThrow(/mismatch/);
  });
  it("preview/sandbox build allows sandbox", () => {
    configureBuild(SANDBOX_PK);
    expect(assertStripeEnvironment("sandbox")).toBe("sandbox");
  });
  it("rejects values that are neither environment", () => {
    configureBuild(LIVE_PK);
    for (const bad of [undefined, null, "", "LIVE", "production", 1, {}]) {
      expect(() => assertStripeEnvironment(bad)).toThrow(/Invalid Stripe environment/);
    }
  });
  it("fails closed when the deployment has no publishable key", () => {
    configureBuild(undefined);
    expect(() => assertStripeEnvironment("live")).toThrow(/not configured/);
    expect(() => assertStripeEnvironment("sandbox")).toThrow(/not configured/);
  });
});

describe("createCheckoutSession", () => {
  it("production/live build refuses environment: sandbox before any Stripe call", async () => {
    configureBuild(LIVE_PK);
    await expect(checkout(input("sandbox"))).rejects.toThrow(/mismatch/);
    expect(createdFor).toEqual([]);
    expect(sessionsCreate).not.toHaveBeenCalled();
  });
  it("production/live build still creates a live session", async () => {
    configureBuild(LIVE_PK);
    await expect(checkout(input("live"))).resolves.toBe("cs_fixture_secret");
    expect(createdFor).toEqual(["live"]);
    expect(sessionsCreate).toHaveBeenCalledTimes(1);
  });
  it("preview/sandbox build refuses environment: live", async () => {
    configureBuild(SANDBOX_PK);
    await expect(checkout(input("live"))).rejects.toThrow(/mismatch/);
    expect(sessionsCreate).not.toHaveBeenCalled();
  });
  it("preview/sandbox build still creates a sandbox session", async () => {
    configureBuild(SANDBOX_PK);
    await expect(checkout(input("sandbox"))).resolves.toBe("cs_fixture_secret");
    expect(createdFor).toEqual(["sandbox"]);
  });
  it("constructs return_url on the server and ignores a hostile client-supplied returnUrl", async () => {
    configureBuild(LIVE_PK);
    await expect(
      checkout(
        input("live", {
          returnUrl: "https://attacker.example/phish?session_id={CHECKOUT_SESSION_ID}",
        }),
      ),
    ).resolves.toBe("cs_fixture_secret");
    expect(sessionsCreate).toHaveBeenCalledTimes(1);
    const params = sessionsCreate.mock.calls[0][0] as { return_url: string };
    expect(params.return_url).toBe(
      "https://satus.sh/checkout/success?session_id={CHECKOUT_SESSION_ID}",
    );
    expect(params.return_url).not.toContain("attacker.example");
  });
  it("works when callers omit returnUrl completely", async () => {
    configureBuild(LIVE_PK);
    await expect(checkout(input("live"))).resolves.toBe("cs_fixture_secret");
    const params = sessionsCreate.mock.calls[0][0] as { return_url: string };
    expect(params.return_url).toBe(
      "https://satus.sh/checkout/success?session_id={CHECKOUT_SESSION_ID}",
    );
  });
});
