import { readFileSync } from "node:fs";
import type { PeerCertificate } from "node:tls";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Client } from "pg";
import { postgresClientConfig, postgresSslOptions } from "./postgres-ssl.js";

const unusedCert = {} as PeerCertificate;

describe("postgresSslOptions", () => {
  it.each([
    "db.example/app?sslmode=verify-full",
    "db.supabase.co/app?application_name=satus&SSLMode=Verify-Full",
  ])("verify-full checks the certificate and the hostname for %s", (target) => {
    const ssl = postgresSslOptions(new URL(`postgres://${target}`));
    expect(ssl).toEqual({ rejectUnauthorized: true });
    expect(ssl).not.toHaveProperty("checkServerIdentity");
  });

  it.each([
    "db.example/app?sslmode=verify-ca",
    "db.example/app?application_name=satus&SSLMode=Verify-CA",
  ])("verify-ca checks the certificate chain and skips the hostname for %s", (target) => {
    const ssl = postgresSslOptions(new URL(`postgres://${target}`));
    expect(ssl?.rejectUnauthorized).toBe(true);
    expect(ssl?.checkServerIdentity?.("evil.example", unusedCert)).toBeUndefined();
  });

  it.each([
    "db.example/app?sslmode=require",
    "db.example/app?application_name=satus&sslmode=PREFER",
    "db.supabase.co/app",
    "db.neon.tech/app",
    "db.rds.amazonaws.com/app",
    "db.render.com/app",
  ])("enables TLS for %s", (target) => {
    expect(postgresSslOptions(new URL(`postgres://${target}`))).toEqual({
      rejectUnauthorized: false,
    });
  });

  it.each([
    "localhost/app",
    "localhost/app?sslmode=disable",
    "db.supabase.co/app?sslmode=disable",
    "localhost/app?application_name=db.supabase.co",
    "db.supabase.co.example/app",
    "db.supabase.co/app?host=localhost",
  ])("leaves SSL unset for %s", (target) => {
    expect(postgresSslOptions(new URL(`postgres://${target}`))).toBeUndefined();
  });
});

describe("postgresClientConfig", () => {
  it("passes verify-full through to the pg client, including hostname checks", () => {
    const client = new Client(
      postgresClientConfig("postgres://db.supabase.co/app?sslmode=verify-full"),
    );
    expect(client.ssl).toEqual({ rejectUnauthorized: true });
    expect(client.ssl).not.toHaveProperty("checkServerIdentity");
  });

  it("passes verify-ca through to the pg client and skips the hostname", () => {
    const client = new Client(
      postgresClientConfig(
        "postgres://db.supabase.co/app?application_name=satus&SSLMODE=Verify-CA",
      ),
    );
    expect(client.ssl.rejectUnauthorized).toBe(true);
    expect(client.ssl.checkServerIdentity?.("evil.example", unusedCert)).toBeUndefined();
  });

  it.each(["require", "prefer"])("preserves pg's TLS settings for %s", (mode) => {
    const dsn = "postgres://db.example/app?sslmode=" + mode;
    const client = new Client(
      postgresClientConfig(`postgres://db.example/app?SSLMode=${mode.toUpperCase()}`),
    );
    expect(client.ssl).toEqual(new Client({ connectionString: dsn }).ssl);
  });

  it("honors verification when pg reads the host from the query", () => {
    const client = new Client(
      postgresClientConfig("postgres://user@/app?host=db.supabase.co&SSLMode=Verify-Full"),
    );
    expect(client.host).toBe("db.supabase.co");
    expect(client.ssl).toEqual({ rejectUnauthorized: true });
    expect(client.ssl).not.toHaveProperty("checkServerIdentity");
  });

  it("retains the root certificate and other DSN options with verify-full", () => {
    const url = new URL("postgres://db.supabase.co/app?sslmode=verify-full&application_name=satus");
    // The constructor reads the file contents. No TLS handshake is needed.
    url.searchParams.set("sslrootcert", fileURLToPath(import.meta.url));
    const config = postgresClientConfig(url.toString());
    expect(config.application_name).toBe("satus");
    expect(new Client(config).ssl).toEqual({
      ca: readFileSync(new URL(import.meta.url), "utf8"),
      rejectUnauthorized: true,
    });
  });

  it("passes mixed-case disable through to pg on a managed host", () => {
    const client = new Client(
      postgresClientConfig("postgres://db.supabase.co/app?SSLMode=Disable"),
    );
    expect(client.ssl).toBe(false);
  });
});
