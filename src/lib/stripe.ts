/**
 * Stripe.js client-side loader.
 *
 * Reads VITE_PAYMENTS_CLIENT_TOKEN from Vite-injected env. Token prefix
 * (`pk_test_` vs `pk_live_`) determines which environment we're in; the
 * value is passed to server functions so they pick the right gateway key.
 */

import { loadStripe, type Stripe } from "@stripe/stripe-js";

// Duplicated locally so this client-safe module has no cross-tree imports
// into stripe.server.ts. Values are structurally identical.
export type StripeEnv = "sandbox" | "live";

function configuredClientToken(): string | undefined {
  return (import.meta.env.VITE_PAYMENTS_CLIENT_TOKEN as string | undefined) || undefined;
}

let stripePromise: Promise<Stripe | null> | null = null;

export function getStripe(): Promise<Stripe | null> {
  if (!stripePromise) {
    const clientToken = configuredClientToken();
    if (!clientToken) {
      throw new Error("VITE_PAYMENTS_CLIENT_TOKEN is not set");
    }
    stripePromise = loadStripe(clientToken).then(
      (stripe) => {
        // Clear cached promise on null so a subsequent retry can re-attempt
        // loading Stripe.js (e.g. after a transient network blip).
        if (!stripe) stripePromise = null;
        return stripe;
      },
      (err) => {
        stripePromise = null;
        throw err;
      },
    );
  }
  return stripePromise;
}

export function getStripeEnvironment(): StripeEnv {
  return configuredClientToken()?.startsWith("pk_test_") ? "sandbox" : "live";
}
