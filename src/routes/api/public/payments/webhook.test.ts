/**
 * Tests for the two decisions in the payments webhook whose failure mode is
 * silence.
 *
 * `ownershipOf` / `handleCheckoutCompleted`: this endpoint sits on a Stripe
 * account shared with booked.co, petsupplies.co and PasskeyBridge, and Stripe
 * delivers every `checkout.session.completed` on the account to it. Until
 * 2026-09-15 the handler issued a satus license for any subscription
 * checkout, whoever's it was. Nothing failed; the wrong customer got a key.
 *
 * `subscriptionIdFromCharge`: the charge → subscription lookup that
 * `charge.refunded` uses to decide which license to revoke. When it returns
 * null the handler logs "no subscription" and returns 200; Stripe sees a
 * success, nothing retries, and a refunded customer keeps working access.
 * `Charge.invoice` existed before API version 2025-03-31.basil and was
 * removed by it, and this endpoint is registered with `api_version: null`,
 * so which shape arrives is decided by an account-level Dashboard setting.
 *
 * Nothing talks to Stripe, Supabase or the email route. Every client is a
 * stub that records its calls into one list, so a test can assert not only
 * what happened but what did not.
 */

import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  EnqueueTransactionalEmailInput,
  EnqueueTransactionalEmailResult,
} from "@/lib/email-enqueue.server";
import type { WebhookFailureArgs } from "@/lib/webhook-alerts.server";

vi.mock("@/lib/stripe.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stripe.server")>();
  return { ...actual, createStripeClient: () => stripeStub };
});

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: dbStub }));
vi.mock("@/lib/webhook-alerts.server", () => ({
  notifyWebhookFailure: (args: WebhookFailureArgs) => {
    alertCalls.push(args);
    calls.push({ op: "notifyWebhookFailure", arg: args });
    return Promise.resolve();
  },
}));
vi.mock("@/lib/email-enqueue.server", () => ({
  enqueueTransactionalEmail: (args: EnqueueTransactionalEmailInput) => {
    calls.push({ op: "enqueueEmail", arg: args });
    return emailEnqueueImpl(args);
  },
}));

type StubCall = { op: string; arg: unknown };

const calls: StubCall[] = [];
const alertCalls: WebhookFailureArgs[] = [];
let invoicePaymentsResult: Array<{ invoice: unknown }> = [];
let invoiceRetrieveResult: unknown = null;
let subscriptionRetrieveResult: unknown = null;
let emailEnqueueImpl: (
  args: EnqueueTransactionalEmailInput,
) => Promise<EnqueueTransactionalEmailResult> = async () => ({
  ok: true,
  status: "queued",
  messageId: "msg_fixture",
});

const stripeStub = {
  invoices: {
    retrieve: (id: string) => {
      calls.push({ op: "invoices.retrieve", arg: id });
      return Promise.resolve(invoiceRetrieveResult);
    },
  },
  invoicePayments: {
    list: (params: unknown) => {
      calls.push({ op: "invoicePayments.list", arg: params });
      return Promise.resolve({ data: invoicePaymentsResult });
    },
  },
  subscriptions: {
    retrieve: (id: string, params?: unknown) => {
      calls.push({ op: "subscriptions.retrieve", arg: { id, params } });
      return Promise.resolve(subscriptionRetrieveResult);
    },
  },
};

type LicenseRow = Record<string, unknown>;
const licenses = new Map<string, LicenseRow>();

/** Models the unique subscription id and records writes and email requests. */
const dbStub = {
  rpc: () => Promise.resolve({ data: 1, error: null }),
  from: (table: string) => {
    calls.push({ op: "db.from", arg: table });
    const filters: Array<[string, string]> = [];
    let pendingUpdate: LicenseRow | undefined;
    const matching = () =>
      [...licenses.values()].find((row) => filters.every(([field, value]) => row[field] === value));
    const chain = {
      select: () => chain,
      eq: (field: string, value: string) => {
        filters.push([field, value]);
        return chain;
      },
      maybeSingle: () => Promise.resolve({ data: matching() ?? null }),
      single: () => Promise.resolve({ data: matching() ?? null }),
      upsert: (row: LicenseRow, options?: { ignoreDuplicates?: boolean }) => {
        calls.push({ op: "db.upsert", arg: row });
        const id = String(row.stripe_subscription_id);
        if (!options?.ignoreDuplicates || !licenses.has(id)) licenses.set(id, { ...row });
        return Promise.resolve({ error: null });
      },
      update: (values: LicenseRow) => {
        pendingUpdate = values;
        return chain;
      },
      then: (resolve: (result: { error: null }) => void) => {
        const row = matching();
        if (row && pendingUpdate) Object.assign(row, pendingUpdate);
        resolve({ error: null });
      },
    };
    return chain;
  },
};

const { handleCheckoutCompleted, ownershipOf, subscriptionIdFromCharge, Route } =
  await import("./webhook");
const { Route: VerifyRoute } = await import("../license/verify");

const realFetch = globalThis.fetch;

beforeEach(() => {
  calls.length = 0;
  alertCalls.length = 0;
  invoicePaymentsResult = [];
  invoiceRetrieveResult = null;
  subscriptionRetrieveResult = null;
  licenses.clear();
  emailEnqueueImpl = async () => ({
    ok: true,
    status: "queued",
    messageId: "msg_fixture",
  });
  // Webhook must enqueue in-process — never call fetch (which would risk
  // posting SUPABASE_SERVICE_ROLE_KEY to production when PUBLIC_SITE_URL is unset).
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ op: "fetch", arg: { url: String(url), body: init?.body } });
    throw new Error(`unexpected fetch call to ${String(url)}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ops = () => calls.map((c) => c.op);

// ---------------------------------------------------------------------------
// Fixtures: the three products that actually share the account, shaped the
// way their live objects are shaped (checked 2026-09-15).
// ---------------------------------------------------------------------------

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: "cs_fixture",
    mode: "subscription",
    subscription: "sub_fixture",
    customer: "cus_fixture",
    customer_details: { email: "Buyer@Example.com" },
    metadata: {},
    ...overrides,
  } as never;
}

function subscription(item: Record<string, unknown>, metadata: Record<string, string> = {}) {
  return {
    id: "sub_fixture",
    status: "active",
    cancel_at_period_end: false,
    metadata,
    items: { data: [{ current_period_end: 4070908800, price: item }] },
  } as never;
}

/** booked.co: `booked_` lookup key, `app` metadata, Lovable-managed price. */
const bookedPrice = {
  id: "price_booked",
  lookup_key: "booked_pro_monthly",
  product: { id: "prod_booked", name: "Booked Pro" },
};
const bookedMetadata = { app: "booked", plan: "pro" };

/** PasskeyBridge: no lookup key, no metadata, product simply named "Pro". */
const passkeyBridgePrice = {
  id: "price_pkb",
  lookup_key: null,
  product: { id: "prod_pkb", name: "Pro" },
};

/** satus: `satus_` lookup key; our checkout also stamps `source`. */
const satusPrice = {
  id: "price_satus",
  lookup_key: "satus_pro_monthly",
  product: { id: "prod_satus", name: "satus.sh — Pro" },
};
const satusMetadata = { source: "satus.sh", price_id: "satus_pro_monthly" };

describe("ownershipOf", () => {
  it("trusts the session metadata our checkout stamps", () => {
    expect(ownershipOf({ metadata: satusMetadata }, subscription(passkeyBridgePrice))).toEqual({
      ours: true,
      via: "session.metadata",
    });
  });

  it("trusts the subscription metadata our checkout stamps", () => {
    expect(ownershipOf({ metadata: {} }, subscription(passkeyBridgePrice, satusMetadata))).toEqual({
      ours: true,
      via: "subscription.metadata",
    });
  });

  it("accepts a satus_ lookup key with no metadata at all (a Dashboard sale)", () => {
    expect(ownershipOf({ metadata: {} }, subscription(satusPrice))).toEqual({
      ours: true,
      via: "lookup_key",
    });
  });

  it("rejects booked.co", () => {
    expect(ownershipOf({ metadata: {} }, subscription(bookedPrice, bookedMetadata))).toEqual({
      ours: false,
      product: "Booked Pro",
      namedSatus: false,
    });
  });

  it("rejects PasskeyBridge, which has neither a lookup key nor metadata", () => {
    expect(ownershipOf({ metadata: {} }, subscription(passkeyBridgePrice))).toEqual({
      ours: false,
      product: "Pro",
      namedSatus: false,
    });
  });

  it("trips the wire for a satus-named product that carries no marker", () => {
    const unmarked = { ...satusPrice, lookup_key: null };
    expect(ownershipOf({ metadata: {} }, subscription(unmarked))).toEqual({
      ours: false,
      product: "satus.sh — Pro",
      namedSatus: true,
    });
  });

  it("never trips the wire on an unexpanded product id", () => {
    const unexpanded = { id: "price_x", lookup_key: null, product: "prod_satus_lookalike" };
    expect(ownershipOf({ metadata: {} }, subscription(unexpanded))).toMatchObject({
      ours: false,
      namedSatus: false,
    });
  });
});

describe("handleCheckoutCompleted", () => {
  // The regression this block exists for.
  it("issues nothing for another product's checkout", async () => {
    subscriptionRetrieveResult = subscription(bookedPrice, bookedMetadata);

    await handleCheckoutCompleted(session(), "live");

    expect(ops()).toEqual(["subscriptions.retrieve"]);
    expect(calls[0].arg).toEqual({
      id: "sub_fixture",
      params: { expand: ["items.data.price.product"] },
    });
  });

  it("still issues a satus license, and emails the key in-process with no HTTP self-fetch", async () => {
    subscriptionRetrieveResult = subscription(satusPrice, satusMetadata);

    await handleCheckoutCompleted(session({ metadata: satusMetadata }), "live");

    expect(ops()).toEqual([
      "subscriptions.retrieve",
      "db.from",
      "db.upsert",
      "db.from",
      "enqueueEmail",
    ]);
    expect(ops()).not.toContain("fetch");
    const upsert = calls.find((c) => c.op === "db.upsert")!.arg as Record<string, unknown>;
    expect(upsert).toMatchObject({
      email: "buyer@example.com",
      stripe_subscription_id: "sub_fixture",
      plan: "satus_pro_monthly",
      status: "active",
      environment: "live",
      revoked_at: null,
    });
    expect(String(upsert.license_key)).toMatch(/^satus_live_[0-9a-f]{32}$/);
    const mail = calls.find((c) => c.op === "enqueueEmail")!.arg as EnqueueTransactionalEmailInput;
    expect(mail).toMatchObject({
      templateName: "license-delivery",
      recipientEmail: "Buyer@Example.com",
      idempotencyKey: "license-live-sub_fixture",
      templateData: { licenseKey: upsert.license_key },
    });
  });

  it("propagates license-delivery enqueue failures so the webhook returns 500 for Stripe retry", async () => {
    subscriptionRetrieveResult = subscription(satusPrice, satusMetadata);
    emailEnqueueImpl = async () => ({
      ok: false,
      status: "error",
      error: "Failed to enqueue email",
    });

    await expect(
      handleCheckoutCompleted(session({ metadata: satusMetadata }), "live", "evt_enqueue_fail"),
    ).rejects.toThrow(/license-delivery email enqueue failed/);
  });

  it("reuses the existing license key and idempotency key on Stripe retry", async () => {
    subscriptionRetrieveResult = subscription(satusPrice, satusMetadata);
    const existingLicense = {
      stripe_subscription_id: "sub_fixture",
      license_key: "satus_live_" + "a".repeat(32),
      environment: "live",
    };
    licenses.set("sub_fixture", existingLicense);

    await handleCheckoutCompleted(session({ metadata: satusMetadata }), "live", "evt_retry");

    expect(licenses.get("sub_fixture")).toEqual(existingLicense);
    const mail = calls.find((c) => c.op === "enqueueEmail")!.arg as EnqueueTransactionalEmailInput;
    expect(mail.idempotencyKey).toBe("license-live-sub_fixture");
    expect(mail.templateData?.licenseKey).toBe(existingLicense.license_key);
  });

  it("returns cleanly without alerting ops when license-delivery was already queued", async () => {
    subscriptionRetrieveResult = subscription(satusPrice, satusMetadata);
    emailEnqueueImpl = async () => ({
      ok: true,
      status: "already_queued",
      messageId: "msg_original",
    });

    await expect(
      handleCheckoutCompleted(session({ metadata: satusMetadata }), "live", "evt_dup"),
    ).resolves.toBeUndefined();

    expect(alertCalls).toHaveLength(0);
  });

  it("alerts ops without throwing when license-delivery is suppressed", async () => {
    subscriptionRetrieveResult = subscription(satusPrice, satusMetadata);
    emailEnqueueImpl = async () => ({
      ok: false,
      status: "suppressed",
      reason: "email_suppressed",
      suppressionReason: "bounce",
      messageId: "msg_suppressed",
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      handleCheckoutCompleted(session({ metadata: satusMetadata }), "live", "evt_suppressed"),
    ).resolves.toBeUndefined();

    expect(alertCalls).toHaveLength(1);
    expect(alertCalls[0]).toMatchObject({
      eventId: "evt_suppressed:license-email-suppressed",
      eventType: "checkout.session.completed:license-email-suppressed",
      environment: "live",
    });
    expect(String(alertCalls[0].error)).toContain("bounce");
    expect(String(alertCalls[0].error)).toContain("sub_fixture");
    expect(warnSpy).toHaveBeenCalled();
  });

  it("refuses to guess about a satus-named product with no marker", async () => {
    subscriptionRetrieveResult = subscription({ ...satusPrice, lookup_key: null });

    await expect(handleCheckoutCompleted(session(), "live")).rejects.toThrow(/named satus/);

    expect(ops()).toEqual(["subscriptions.retrieve"]);
  });

  it("does not touch Stripe for a one-time payment", async () => {
    await handleCheckoutCompleted(session({ mode: "payment" }), "live");

    expect(calls).toEqual([]);
  });
});

describe("subscriptionIdFromCharge", () => {
  /** A basil-era invoice: no top-level `subscription`, details under `parent`. */
  function modernInvoice(subscriptionId: string) {
    return { parent: { subscription_details: { subscription: subscriptionId } } };
  }

  it("reads the pre-basil Charge.invoice string", async () => {
    invoiceRetrieveResult = modernInvoice("sub_pre");

    const id = await subscriptionIdFromCharge({ invoice: "in_pre" } as never, "live");

    expect(id).toBe("sub_pre");
    expect(calls).toEqual([{ op: "invoices.retrieve", arg: "in_pre" }]);
  });

  it("reads a pre-basil expanded Charge.invoice object without a round trip", async () => {
    const id = await subscriptionIdFromCharge(
      { invoice: { subscription: "sub_expanded" } } as never,
      "live",
    );

    expect(id).toBe("sub_expanded");
    expect(calls).toEqual([]);
  });

  // Before the invoice_payments fallback this returned null and the refund
  // revoked nothing.
  it("resolves a basil payload through invoice_payments", async () => {
    invoicePaymentsResult = [{ invoice: "in_basil" }];
    invoiceRetrieveResult = modernInvoice("sub_basil");

    const id = await subscriptionIdFromCharge({ payment_intent: "pi_basil" } as never, "live");

    expect(id).toBe("sub_basil");
    expect(calls[0]).toEqual({
      op: "invoicePayments.list",
      arg: { payment: { type: "payment_intent", payment_intent: "pi_basil" }, limit: 1 },
    });
  });

  it("unwraps an expanded payment intent before filtering", async () => {
    invoicePaymentsResult = [{ invoice: "in_x" }];
    invoiceRetrieveResult = modernInvoice("sub_x");

    await subscriptionIdFromCharge({ payment_intent: { id: "pi_object" } } as never, "live");

    expect(calls[0].arg).toMatchObject({ payment: { payment_intent: "pi_object" } });
  });

  it("returns null for a one-time charge with neither link", async () => {
    expect(await subscriptionIdFromCharge({ id: "ch_1" } as never, "live")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("returns null when the payment intent belongs to no invoice", async () => {
    invoicePaymentsResult = [];

    expect(
      await subscriptionIdFromCharge({ payment_intent: "pi_none" } as never, "live"),
    ).toBeNull();
  });

  it("treats a deleted invoice as untraceable rather than reading absent fields", async () => {
    invoicePaymentsResult = [{ invoice: { deleted: true, id: "in_gone" } }];

    expect(
      await subscriptionIdFromCharge({ payment_intent: "pi_del" } as never, "live"),
    ).toBeNull();
    expect(ops()).toEqual(["invoicePayments.list"]);
  });

  it("prefers Charge.invoice when a payload somehow carries both", async () => {
    invoiceRetrieveResult = modernInvoice("sub_from_invoice");

    const id = await subscriptionIdFromCharge(
      { invoice: "in_both", payment_intent: "pi_both" } as never,
      "live",
    );

    expect(id).toBe("sub_from_invoice");
    expect(ops()).not.toContain("invoicePayments.list");
  });
});

type PostHandler = (ctx: { request: Request }) => Promise<Response>;

function postHandler(route: unknown = Route): PostHandler {
  const h = (route as { options?: { server?: { handlers?: { POST?: PostHandler } } } }).options
    ?.server?.handlers?.POST;
  if (!h) throw new Error("payments webhook POST handler is not registered");
  return h;
}

const WEBHOOK_URL = "https://satus.sh/api/public/payments/webhook";
const FIXTURE_WEBHOOK_SECRET = "whsec_test_fixture_not_a_real_secret";

function signedEvent(type: string, object: unknown) {
  const payload = JSON.stringify({
    id: "evt_fixture",
    object: "event",
    type,
    livemode: false,
    data: { object },
  });
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: FIXTURE_WEBHOOK_SECRET,
  });
  return postHandler()({
    request: new Request("http://localhost/api/public/payments/webhook?env=sandbox", {
      method: "POST",
      headers: { "stripe-signature": signature },
      body: payload,
    }),
  });
}

async function verify(key: unknown) {
  const res = await postHandler(VerifyRoute)({
    request: new Request("http://localhost/api/public/license/verify", {
      method: "POST",
      body: JSON.stringify({ key }),
    }),
  });
  expect(res.status).toBe(200);
  return res.json();
}

describe("signed sandbox license fulfillment", () => {
  beforeEach(() => {
    vi.stubEnv("PAYMENTS_SANDBOX_WEBHOOK_SECRET", FIXTURE_WEBHOOK_SECRET);
    vi.spyOn(console, "error").mockImplementation(() => {});
    subscriptionRetrieveResult = subscription(satusPrice, satusMetadata);
  });

  it.each(["error result", "exception"])(
    "retries delivery after an enqueue %s",
    async (failure) => {
      const checkout = session({ metadata: satusMetadata });
      const enqueue = emailEnqueueImpl;
      emailEnqueueImpl = async () => {
        if (failure === "exception") throw new Error("Fixture enqueue exception");
        return { ok: false, status: "error", error: "Failed to enqueue email" };
      };
      expect((await signedEvent("checkout.session.completed", checkout)).status).toBe(500);
      const key = licenses.get("sub_fixture")?.license_key;
      expect(key).toMatch(/^satus_test_[a-f0-9]{32}$/);

      emailEnqueueImpl = enqueue;
      expect((await signedEvent("checkout.session.completed", checkout)).status).toBe(200);
      expect(licenses.size).toBe(1);
      expect(licenses.get("sub_fixture")?.license_key).toBe(key);
      expect(await verify(key)).toMatchObject({ valid: true, plan: "pro" });
      const deliveries = calls.filter((call) => call.op === "enqueueEmail").map((call) => call.arg);
      expect(deliveries).toHaveLength(2);
      expect(deliveries[0]).toEqual(deliveries[1]);
      expect(deliveries[1]).toMatchObject({
        templateName: "license-delivery",
        idempotencyKey: "license-sandbox-sub_fixture",
        templateData: { licenseKey: key },
      });
    },
  );

  it("uses one stored key across concurrent deliveries", async () => {
    const checkout = session();
    await Promise.all([
      handleCheckoutCompleted(checkout, "sandbox"),
      handleCheckoutCompleted(checkout, "sandbox"),
    ]);
    expect(licenses.size).toBe(1);
    const key = licenses.get("sub_fixture")?.license_key;
    const deliveries = calls.filter((call) => call.op === "enqueueEmail");
    expect(deliveries).toHaveLength(2);
    for (const { arg } of deliveries) {
      expect(arg).toMatchObject({
        idempotencyKey: "license-sandbox-sub_fixture",
        templateData: { licenseKey: key },
      });
    }
  });

  it.each([
    ["customer.subscription.deleted", { id: "sub_fixture" }, "canceled"],
    ["charge.refunded", { id: "ch_fixture", payment_intent: "pi_fixture" }, "refunded"],
  ])(
    "keeps a license revoked after %s and a checkout replay",
    async (type, eventObject, status) => {
      invoicePaymentsResult = [{ invoice: "in_fixture" }];
      invoiceRetrieveResult = { parent: { subscription_details: { subscription: "sub_fixture" } } };
      const checkout = session();
      expect((await signedEvent("checkout.session.completed", checkout)).status).toBe(200);
      const key = licenses.get("sub_fixture")?.license_key;
      expect(await verify(key)).toMatchObject({ valid: true, plan: "pro" });

      expect((await signedEvent(type, eventObject)).status).toBe(200);
      expect(licenses.get("sub_fixture")).toMatchObject({ status, revoked_at: expect.any(String) });
      expect(await verify(key)).toEqual({ valid: false, reason: "revoked" });

      const mailRequests = calls.filter((call) => call.op === "enqueueEmail").length;
      expect((await signedEvent("checkout.session.completed", checkout)).status).toBe(200);
      expect(await verify(key)).toEqual({ valid: false, reason: "revoked" });
      expect(calls.filter((call) => call.op === "enqueueEmail")).toHaveLength(mailRequests);
    },
  );
});

function unsignedRequest(): Request {
  return new Request(WEBHOOK_URL, { method: "POST" });
}

function mismatchedSignatureRequest(): Request {
  const ts = Math.floor(Date.now() / 1000);
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: { "stripe-signature": `t=${ts},v1=${"ab".repeat(32)}` },
    body: JSON.stringify({
      id: "evt_fixture",
      object: "event",
      type: "checkout.session.completed",
      livemode: true,
      data: { object: { id: "cs_fixture" } },
    }),
  });
}

async function signedWebhookRequest(
  payload: Record<string, unknown>,
  secret: string,
): Promise<Request> {
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${body}`));
  const v1 = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: { "stripe-signature": `t=${ts},v1=${v1}` },
    body,
  });
}

describe("POST license email failure and suppression responses", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("returns 500 and triggers notifyWebhookFailure when license-delivery enqueue fails", async () => {
    vi.stubEnv("PAYMENTS_LIVE_WEBHOOK_SECRET", FIXTURE_WEBHOOK_SECRET);
    subscriptionRetrieveResult = subscription(satusPrice, satusMetadata);
    emailEnqueueImpl = async () => ({
      ok: false,
      status: "error",
      error: "Failed to enqueue email",
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const req = await signedWebhookRequest(
      {
        id: "evt_enqueue_500",
        object: "event",
        type: "checkout.session.completed",
        livemode: true,
        data: { object: session({ metadata: satusMetadata }) },
      },
      FIXTURE_WEBHOOK_SECRET,
    );

    const res = await postHandler()({ request: req });

    expect(res.status).toBe(500);
    expect(alertCalls).toHaveLength(1);
    expect(alertCalls[0]).toMatchObject({
      eventId: "evt_enqueue_500",
      eventType: "checkout.session.completed",
      environment: "live",
    });
  });

  it("returns 200 and raises an ops alert without retry loop when license-delivery is suppressed", async () => {
    vi.stubEnv("PAYMENTS_LIVE_WEBHOOK_SECRET", FIXTURE_WEBHOOK_SECRET);
    subscriptionRetrieveResult = subscription(satusPrice, satusMetadata);
    emailEnqueueImpl = async () => ({
      ok: false,
      status: "suppressed",
      reason: "email_suppressed",
      suppressionReason: "complaint",
      messageId: "msg_sup_200",
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const req = await signedWebhookRequest(
      {
        id: "evt_suppressed_200",
        object: "event",
        type: "checkout.session.completed",
        livemode: true,
        data: { object: session({ metadata: satusMetadata }) },
      },
      FIXTURE_WEBHOOK_SECRET,
    );

    const res = await postHandler()({ request: req });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(alertCalls).toHaveLength(1);
    expect(alertCalls[0]).toMatchObject({
      eventId: "evt_suppressed_200:license-email-suppressed",
      eventType: "checkout.session.completed:license-email-suppressed",
      environment: "live",
    });
  });
});

describe("signature failure log level", () => {
  it("logs a request with no signature at warn and returns a generic 400", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await postHandler()({ request: unsignedRequest() });

    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Invalid signature");
    expect(warnSpy).toHaveBeenCalledWith("[payments-webhook] unsigned request");
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("logs a signature mismatch at error and does not include the signing secret", async () => {
    vi.stubEnv("PAYMENTS_LIVE_WEBHOOK_SECRET", FIXTURE_WEBHOOK_SECRET);
    vi.stubEnv("PAYMENTS_SANDBOX_WEBHOOK_SECRET", FIXTURE_WEBHOOK_SECRET);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await postHandler()({ request: mismatchedSignatureRequest() });
    const logged = errorSpy.mock.calls
      .map((args) =>
        args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "),
      )
      .join("\n");

    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Invalid signature");
    expect(logged).toContain("[payments-webhook] signature verification failed");
    expect(logged).toContain("Invalid webhook signature");
    expect(logged).not.toContain(FIXTURE_WEBHOOK_SECRET);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
