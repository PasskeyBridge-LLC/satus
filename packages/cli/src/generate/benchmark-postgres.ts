import { readFileSync } from "node:fs";
import { checkServerIdentity } from "node:tls";
import { Client } from "pg";
import { postgresSslOptions } from "./postgres-ssl.js";

/** Connect a release benchmark using pg's usual PG environment variables and verified TLS. */
export function benchmarkPostgresClient(): Client {
  const mode = process.env.PGSSLMODE?.toLowerCase() || "verify-full";
  const ssl = postgresSslOptions(
    new URL(`postgres://localhost/?sslmode=${encodeURIComponent(mode)}`),
  );
  if (!ssl?.rejectUnauthorized) {
    throw new Error("Set PGSSLMODE to verify-full or verify-ca for the Postgres benchmark.");
  }

  const rootCert = process.env.PGSSLROOTCERT;
  const host = process.env.PGHOST || "localhost";
  return new Client({
    host,
    ssl: {
      ...ssl,
      // Validate the configured host even when the runtime omits SNI for an IP literal.
      checkServerIdentity:
        ssl.checkServerIdentity ?? ((_name, cert) => checkServerIdentity(host, cert)),
      ...(rootCert ? { ca: readFileSync(rootCert, "utf8") } : {}),
    },
  });
}
