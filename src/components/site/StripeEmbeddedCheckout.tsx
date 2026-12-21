/**
 * Embedded Stripe checkout. Renders inline (no redirect) and lets the server
 * set `return_url` to `/checkout/success?session_id=…`.
 *
 * Loads Stripe.js and the checkout session client-side inside an effect so
 * SSR never calls `getStripe()` (preventing 500s when the publishable token
 * is absent) and renders explicit loading, error, retry, and support fallback
 * UI when Stripe.js or session creation fails.
 */

import { EmbeddedCheckout, EmbeddedCheckoutProvider } from "@stripe/react-stripe-js";
import { Component, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { loadEmbeddedCheckout, type CheckoutLoadResult } from "@/lib/checkout-loader";

const SUPPORT_EMAIL = "support@satus.sh";
const RENDER_ERROR_MESSAGE = "Checkout hit an unexpected error while rendering. Please retry.";

interface Props {
  priceId: string;
  quantity?: number;
}

interface ErrorBoundaryProps {
  onRetry: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class CheckoutErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  private handleRetry = () => {
    this.setState({ hasError: false });
    this.props.onRetry();
  };

  render() {
    if (this.state.hasError) {
      return <CheckoutErrorFallback message={RENDER_ERROR_MESSAGE} onRetry={this.handleRetry} />;
    }
    return this.props.children;
  }
}

export function CheckoutLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="border border-[var(--hairline)] bg-white/40 p-6 font-mono text-[12px] text-[var(--mute)]"
    >
      <span className="text-[var(--signal)]">§07</span>
      <span className="mx-3 text-[var(--hairline)]">|</span>
      <span>Loading checkout…</span>
    </div>
  );
}

export function CheckoutErrorFallback({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="border border-[var(--hairline)] bg-white/40 p-6">
      <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--mute)]">
        <span className="text-[var(--signal)]">§ERR</span>
        <span className="mx-3 text-[var(--hairline)]">|</span>
        <span>Checkout unavailable</span>
      </div>
      <p className="mt-4 max-w-[60ch] text-[14px] leading-[1.6] text-[var(--ink)]">{message}</p>
      <div className="mt-5 flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex h-10 cursor-pointer items-center whitespace-nowrap bg-[var(--ink)] px-4 font-mono text-[11px] uppercase tracking-[0.18em] text-[var(--paper)] transition-colors hover:bg-[var(--signal)]"
        >
          retry
        </button>
        <p className="font-mono text-[12px] text-[var(--mute)]">
          Still stuck? Email{" "}
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="text-[var(--signal)] underline hover:opacity-80"
          >
            {SUPPORT_EMAIL}
          </a>
          .
        </p>
      </div>
    </div>
  );
}

type CheckoutViewState = { status: "loading" } | CheckoutLoadResult;

export function StripeEmbeddedCheckout({ priceId, quantity }: Props) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<CheckoutViewState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });

    void loadEmbeddedCheckout({ priceId, quantity }).then((result) => {
      if (!cancelled) {
        setState(result);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [priceId, quantity, attempt]);

  const handleRetry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  // Memoize options by clientSecret so EmbeddedCheckoutProvider never remounts
  // on unrelated re-renders (which would throw "cannot change client secret
  // after creation").
  const readyClientSecret = state.status === "ready" ? state.clientSecret : null;
  const options = useMemo(
    () => (readyClientSecret ? { clientSecret: readyClientSecret } : null),
    [readyClientSecret],
  );

  return (
    <div id="checkout">
      {state.status === "loading" && <CheckoutLoadingFallback />}
      {state.status === "error" && (
        <CheckoutErrorFallback message={state.message} onRetry={handleRetry} />
      )}
      {state.status === "ready" && options && (
        <CheckoutErrorBoundary key={attempt} onRetry={handleRetry}>
          <EmbeddedCheckoutProvider key={attempt} stripe={state.stripe} options={options}>
            <EmbeddedCheckout />
          </EmbeddedCheckoutProvider>
        </CheckoutErrorBoundary>
      )}
    </div>
  );
}
