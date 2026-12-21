/**
 * Client-side loader for Stripe Embedded Checkout.
 *
 * Isolates the async Stripe.js + checkout-session fetch lifecycle from React
 * rendering so errors (missing publishable key, blocked js.stripe.com, or
 * server session creation failure) turn into structured state rather than a
 * blank container or unhandled rejection.
 */

import type { Stripe } from "@stripe/stripe-js";
import { getStripe, getStripeEnvironment, type StripeEnv } from "@/lib/stripe";
import { createCheckoutSession } from "@/lib/payments.functions";

export type CheckoutLoadResult =
  | { status: "ready"; stripe: Stripe; clientSecret: string }
  | { status: "error"; reason: "stripe_unavailable" | "session_failed"; message: string };

export const STRIPE_UNAVAILABLE_MESSAGE =
  "Could not load Stripe checkout. Check your connection or disable any script blocker for js.stripe.com, then retry.";

export const SESSION_FAILED_MESSAGE = "Could not start a checkout session right now. Please retry.";

export interface LoadEmbeddedCheckoutDeps {
  getStripeFn?: () => Promise<Stripe | null>;
  createSessionFn?: (input: {
    data: { priceId: string; quantity?: number; environment: StripeEnv };
  }) => Promise<string | null | undefined>;
  getEnvironmentFn?: () => StripeEnv;
}

export async function loadEmbeddedCheckout(
  args: { priceId: string; quantity?: number },
  deps: LoadEmbeddedCheckoutDeps = {},
): Promise<CheckoutLoadResult> {
  const loadStripeFn = deps.getStripeFn ?? getStripe;
  const createSession = deps.createSessionFn ?? createCheckoutSession;
  const getEnv = deps.getEnvironmentFn ?? getStripeEnvironment;

  let stripe: Stripe | null;
  try {
    stripe = await loadStripeFn();
  } catch {
    return {
      status: "error",
      reason: "stripe_unavailable",
      message: STRIPE_UNAVAILABLE_MESSAGE,
    };
  }

  if (!stripe) {
    return {
      status: "error",
      reason: "stripe_unavailable",
      message: STRIPE_UNAVAILABLE_MESSAGE,
    };
  }

  try {
    const secret = await createSession({
      data: {
        priceId: args.priceId,
        quantity: args.quantity,
        environment: getEnv(),
      },
    });
    if (!secret) {
      return {
        status: "error",
        reason: "session_failed",
        message: SESSION_FAILED_MESSAGE,
      };
    }
    return { status: "ready", stripe, clientSecret: secret };
  } catch {
    return {
      status: "error",
      reason: "session_failed",
      message: SESSION_FAILED_MESSAGE,
    };
  }
}
