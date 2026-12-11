import { readFileSync } from "node:fs";
import type { PeerCertificate } from "node:tls";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { benchmarkPostgresClient } from "./benchmark-postgres.js";

const cert = { subjectaltname: "DNS:localhost" } as PeerCertificate;

afterEach(() => vi.unstubAllEnvs());

describe("benchmarkPostgresClient", () => {
  it("defaults to certificate verification and checks the configured hostname", () => {
    vi.stubEnv("PGSSLMODE", undefined);
    vi.stubEnv("PGSSLROOTCERT", undefined);
    vi.stubEnv("PGHOST", "127.0.0.1");
    const client = benchmarkPostgresClient();
    expect(client.host).toBe("127.0.0.1");
    expect(client.ssl.rejectUnauthorized).toBe(true);
    expect(client.ssl.checkServerIdentity("localhost", cert)).toMatchObject({
      code: "ERR_TLS_CERT_ALTNAME_INVALID",
    });
  });

  it("supports verify-ca with a private CA and skips hostname checking", () => {
    vi.stubEnv("PGSSLMODE", "VERIFY-CA");
    vi.stubEnv("PGSSLROOTCERT", fileURLToPath(import.meta.url));
    const client = benchmarkPostgresClient();
    expect(client.ssl.ca).toBe(readFileSync(new URL(import.meta.url), "utf8"));
    expect(client.ssl.rejectUnauthorized).toBe(true);
    expect(client.ssl.checkServerIdentity("db.example.test", cert)).toBeUndefined();
  });

  it("rejects a mode that would disable certificate verification", () => {
    vi.stubEnv("PGSSLMODE", "no-verify");
    expect(() => benchmarkPostgresClient()).toThrow("Set PGSSLMODE to verify-full or verify-ca");
  });
});
