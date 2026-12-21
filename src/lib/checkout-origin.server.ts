/**
 * Server-side origin validation and `return_url` construction for Stripe
 * Embedded Checkout.
 *
 * The client never chooses `return_url`. Accepting a caller-supplied URL lets
 * any external caller mint a valid Checkout Session that redirects to an
 * arbitrary phishing domain. Instead, the server builds `return_url` from a
 * validated origin (canonical production host, this project's Vercel preview
 * hosts, or localhost dev in non-live deployments) with the fixed success path.
 */

import { getRequest } from "@tanstack/react-start/server";
import type { StripeEnv } from "@/lib/stripe.server";

export const CANONICAL_SITE_ORIGIN = "https://satus.sh";
export const CHECKOUT_SUCCESS_PATH = "/checkout/success?session_id={CHECKOUT_SESSION_ID}";

const PRODUCTION_HOSTS = new Set(["satus.sh", "www.satus.sh"]);
const VERCEL_PREVIEW_HOST_RE = /^satus(?:-[a-z0-9-]+)?-passkeybridge(?:-[a-z0-9-]+)?\.vercel\.app$/;

function parseOrigin(raw: string | null | undefined): URL | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    // Reject embedded credentials (e.g. https://satus.sh@evil.example).
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function normalizeVercelHost(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = parseOrigin(withScheme);
  if (!url || url.port !== "") return null;
  const host = url.hostname.toLowerCase();
  return host.endsWith(".vercel.app") ? host : null;
}

export interface CheckoutOriginOptions {
  environment: StripeEnv;
  request?: Request | null;
  env?: Record<string, string | undefined>;
}

/**
 * Whether `rawOrigin` is permitted as a Stripe Checkout `return_url` origin.
 *
 * - Live / Vercel production deployments only allow canonical `satus.sh`
 *   (and `www.satus.sh`) or an explicit `https:` `PUBLIC_SITE_URL`.
 * - Non-production (sandbox) deployments also allow this deployment's
 *   Vercel preview host (`VERCEL_URL`, `VERCEL_BRANCH_URL`, or this project's
 *   `satus-*-passkeybridge*.vercel.app` hosts) and `http://localhost` /
 *   `http://127.0.0.1` for local development.
 */
export function isAllowedCheckoutOrigin(
  rawOrigin: string,
  options: Pick<CheckoutOriginOptions, "environment" | "env">,
): boolean {
  const url = parseOrigin(rawOrigin);
  if (!url) return false;

  const env = options.env ?? process.env;
  const host = url.hostname.toLowerCase();
  const isProdDeployment = env.VERCEL_ENV === "production" || options.environment === "live";

  // Production canonical hosts.
  if (url.protocol === "https:" && url.port === "" && PRODUCTION_HOSTS.has(host)) {
    return true;
  }

  // Explicitly configured deployment site URL.
  const configuredSiteUrl = parseOrigin(env.PUBLIC_SITE_URL);
  if (configuredSiteUrl) {
    const configuredIsSafe = !isProdDeployment || configuredSiteUrl.protocol === "https:";
    if (configuredIsSafe && url.origin === configuredSiteUrl.origin) {
      return true;
    }
  }

  if (isProdDeployment) {
    return false;
  }

  // Project-scoped Vercel preview hosts (never arbitrary *.vercel.app).
  if (url.protocol === "https:" && url.port === "" && host.endsWith(".vercel.app")) {
    const allowedPreviewHosts = new Set<string>(["satus.vercel.app"]);
    const vercelUrlHost = normalizeVercelHost(env.VERCEL_URL);
    if (vercelUrlHost) allowedPreviewHosts.add(vercelUrlHost);
    const vercelBranchHost = normalizeVercelHost(env.VERCEL_BRANCH_URL);
    if (vercelBranchHost) allowedPreviewHosts.add(vercelBranchHost);

    if (allowedPreviewHosts.has(host) || VERCEL_PREVIEW_HOST_RE.test(host)) {
      return true;
    }
  }

  // Local development hosts.
  if (url.protocol === "http:" && (host === "localhost" || host === "127.0.0.1")) {
    return true;
  }

  return false;
}

function extractRequestOriginCandidates(request: Request): string[] {
  const candidates: string[] = [];

  const originHeader = request.headers.get("origin");
  if (originHeader) {
    candidates.push(originHeader);
  }

  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (forwardedHost) {
    const rawProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    const proto = rawProto === "http" || rawProto === "https" ? rawProto : "https";
    candidates.push(`${proto}://${forwardedHost}`);
  }

  const hostHeader = request.headers.get("host")?.trim();
  if (hostHeader) {
    const reqUrl = parseOrigin(request.url);
    const proto = reqUrl?.protocol === "http:" ? "http" : "https";
    candidates.push(`${proto}://${hostHeader}`);
  }

  const reqUrl = parseOrigin(request.url);
  if (reqUrl) {
    candidates.push(reqUrl.origin);
  }

  return candidates;
}

function getCurrentRequestSafe(): Request | null {
  try {
    return getRequest() ?? null;
  } catch {
    return null;
  }
}

export function resolveCheckoutOrigin(options: CheckoutOriginOptions): string {
  const env = options.env ?? process.env;
  const request = options.request === undefined ? getCurrentRequestSafe() : options.request;

  // 1. Prefer the incoming request origin when it matches the explicit
  //    allowlist, so preview and local dev checkouts return to their own host.
  if (request) {
    for (const candidate of extractRequestOriginCandidates(request)) {
      const parsed = parseOrigin(candidate);
      if (
        parsed &&
        isAllowedCheckoutOrigin(parsed.origin, { environment: options.environment, env })
      ) {
        return parsed.origin;
      }
    }
  }

  // 2. Fall back to PUBLIC_SITE_URL if configured and valid for this deployment.
  const configured = parseOrigin(env.PUBLIC_SITE_URL);
  if (
    configured &&
    isAllowedCheckoutOrigin(configured.origin, { environment: options.environment, env })
  ) {
    return configured.origin;
  }

  // 3. On non-production Vercel previews, fall back to the deployment's own
  //    Vercel URL when present.
  const isProdDeployment = env.VERCEL_ENV === "production" || options.environment === "live";
  if (!isProdDeployment) {
    for (const rawHost of [env.VERCEL_BRANCH_URL, env.VERCEL_URL]) {
      const host = normalizeVercelHost(rawHost);
      if (host) {
        const origin = `https://${host}`;
        if (isAllowedCheckoutOrigin(origin, { environment: options.environment, env })) {
          return origin;
        }
      }
    }
  }

  // 4. Canonical production fallback.
  return CANONICAL_SITE_ORIGIN;
}

export function resolveCheckoutReturnUrl(options: CheckoutOriginOptions): string {
  return `${resolveCheckoutOrigin(options)}${CHECKOUT_SUCCESS_PATH}`;
}
