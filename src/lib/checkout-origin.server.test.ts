import { describe, expect, it } from "vitest";
import {
  CANONICAL_SITE_ORIGIN,
  CHECKOUT_SUCCESS_PATH,
  isAllowedCheckoutOrigin,
  resolveCheckoutReturnUrl,
} from "./checkout-origin.server";

describe("isAllowedCheckoutOrigin", () => {
  it("allows canonical production hosts in live and sandbox", () => {
    expect(isAllowedCheckoutOrigin("https://satus.sh", { environment: "live", env: {} })).toBe(
      true,
    );
    expect(isAllowedCheckoutOrigin("https://www.satus.sh", { environment: "live", env: {} })).toBe(
      true,
    );
    expect(isAllowedCheckoutOrigin("https://satus.sh", { environment: "sandbox", env: {} })).toBe(
      true,
    );
  });

  it("rejects hostile origins, spoofs, credentialed URLs, and arbitrary vercel.app hosts", () => {
    const hostile = [
      "https://attacker.example",
      "https://satus.sh.attacker.example",
      "https://satus.sh@attacker.example",
      "http://satus.sh",
      "https://satus.sh:8443",
      "https://attacker-phish.vercel.app",
      "https://satus-fake-otherteam.vercel.app",
      "javascript:alert(1)",
      "not-a-url",
    ];

    for (const origin of hostile) {
      expect(isAllowedCheckoutOrigin(origin, { environment: "live", env: {} }), origin).toBe(false);
      expect(
        isAllowedCheckoutOrigin(origin, {
          environment: "sandbox",
          env: { VERCEL_ENV: "preview", VERCEL_URL: "satus-abc-passkeybridge.vercel.app" },
        }),
        origin,
      ).toBe(false);
    }
  });

  it("rejects localhost and Vercel preview hosts on live/production deployments", () => {
    const prodEnv = {
      VERCEL_ENV: "production",
      VERCEL_URL: "satus-abc-passkeybridge-llc.vercel.app",
    };
    expect(
      isAllowedCheckoutOrigin("http://localhost:3000", { environment: "live", env: prodEnv }),
    ).toBe(false);
    expect(
      isAllowedCheckoutOrigin("https://satus-abc-passkeybridge-llc.vercel.app", {
        environment: "live",
        env: prodEnv,
      }),
    ).toBe(false);
    // Even if sandbox were somehow paired with VERCEL_ENV=production, still fail closed.
    expect(
      isAllowedCheckoutOrigin("http://localhost:3000", { environment: "sandbox", env: prodEnv }),
    ).toBe(false);
  });

  it("allows project Vercel preview hosts and localhost in sandbox/non-production", () => {
    const previewEnv = {
      VERCEL_ENV: "preview",
      VERCEL_URL: "satus-9a8b7c-passkeybridge-llc.vercel.app",
      VERCEL_BRANCH_URL: "satus-git-fix-p0-passkeybridge-llc.vercel.app",
    };
    expect(
      isAllowedCheckoutOrigin("https://satus-9a8b7c-passkeybridge-llc.vercel.app", {
        environment: "sandbox",
        env: previewEnv,
      }),
    ).toBe(true);
    expect(
      isAllowedCheckoutOrigin("https://satus-git-fix-p0-passkeybridge-llc.vercel.app", {
        environment: "sandbox",
        env: previewEnv,
      }),
    ).toBe(true);
    expect(
      isAllowedCheckoutOrigin("http://localhost:3000", { environment: "sandbox", env: {} }),
    ).toBe(true);
    expect(
      isAllowedCheckoutOrigin("http://127.0.0.1:5173", { environment: "sandbox", env: {} }),
    ).toBe(true);
  });
});

describe("resolveCheckoutReturnUrl", () => {
  it("returns canonical satus.sh success URL on live checkout", () => {
    const req = new Request("https://satus.sh/_serverFn/createCheckoutSession", {
      method: "POST",
      headers: { origin: "https://satus.sh" },
    });

    expect(resolveCheckoutReturnUrl({ environment: "live", request: req, env: {} })).toBe(
      `${CANONICAL_SITE_ORIGIN}${CHECKOUT_SUCCESS_PATH}`,
    );
  });

  it("falls back to canonical URL when request carries a hostile Origin or Host header", () => {
    const req = new Request("https://attacker.example/_serverFn/createCheckoutSession", {
      method: "POST",
      headers: {
        origin: "https://attacker.example",
        "x-forwarded-host": "attacker.example",
        "x-forwarded-proto": "https",
      },
    });

    expect(resolveCheckoutReturnUrl({ environment: "live", request: req, env: {} })).toBe(
      `${CANONICAL_SITE_ORIGIN}${CHECKOUT_SUCCESS_PATH}`,
    );
  });

  it("keeps Vercel preview checkout returning to its own allowlisted preview origin", () => {
    const previewOrigin = "https://satus-git-fix-p0-passkeybridge-llc.vercel.app";
    const req = new Request(`${previewOrigin}/_serverFn/createCheckoutSession`, {
      method: "POST",
      headers: { origin: previewOrigin },
    });

    expect(
      resolveCheckoutReturnUrl({
        environment: "sandbox",
        request: req,
        env: {
          VERCEL_ENV: "preview",
          VERCEL_BRANCH_URL: "satus-git-fix-p0-passkeybridge-llc.vercel.app",
          PUBLIC_SITE_URL: "https://satus.sh",
        },
      }),
    ).toBe(`${previewOrigin}${CHECKOUT_SUCCESS_PATH}`);
  });

  it("keeps local dev checkout returning to localhost in sandbox", () => {
    const req = new Request("http://localhost:3000/_serverFn/createCheckoutSession", {
      method: "POST",
      headers: { origin: "http://localhost:3000" },
    });

    expect(
      resolveCheckoutReturnUrl({
        environment: "sandbox",
        request: req,
        env: { PUBLIC_SITE_URL: "https://satus.sh" },
      }),
    ).toBe(`http://localhost:3000${CHECKOUT_SUCCESS_PATH}`);
  });

  it("uses PUBLIC_SITE_URL when no request is present", () => {
    expect(
      resolveCheckoutReturnUrl({
        environment: "live",
        request: null,
        env: { PUBLIC_SITE_URL: "https://satus.sh" },
      }),
    ).toBe(`https://satus.sh${CHECKOUT_SUCCESS_PATH}`);
  });

  it("uses x-forwarded-host when Origin header is absent and host is allowlisted", () => {
    const req = new Request("https://internal.local/_serverFn/createCheckoutSession", {
      method: "POST",
      headers: {
        "x-forwarded-host": "satus-abc-passkeybridge-llc.vercel.app",
        "x-forwarded-proto": "https",
      },
    });

    expect(
      resolveCheckoutReturnUrl({
        environment: "sandbox",
        request: req,
        env: {
          VERCEL_ENV: "preview",
          VERCEL_URL: "satus-abc-passkeybridge-llc.vercel.app",
        },
      }),
    ).toBe(`https://satus-abc-passkeybridge-llc.vercel.app${CHECKOUT_SUCCESS_PATH}`);
  });
});
