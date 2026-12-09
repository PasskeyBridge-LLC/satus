import type { ClientConfig } from "pg";
import type { ConnectionOptions } from "node:tls";
import { parseIntoClientConfig } from "pg-connection-string";

const managedHost = /(?:^|\.)(?:supabase\.co|neon\.tech|rds\.amazonaws\.com|render\.com)$/i;

function sslMode(url: URL): string | undefined {
  let mode: string | undefined;
  for (const [key, value] of url.searchParams) {
    if (key.toLowerCase() === "sslmode") mode = value.toLowerCase();
  }
  return mode;
}

/** libpq verify-ca checks the chain and does not check the hostname. */
function acceptAnyHostname(): undefined {
  return undefined;
}

export function postgresSslOptions(url: URL): ConnectionOptions | undefined {
  const mode = sslMode(url);
  if (mode === "verify-full") return { rejectUnauthorized: true };
  if (mode === "verify-ca")
    return { rejectUnauthorized: true, checkServerIdentity: acceptAnyHostname };
  // Managed hosts can use certificates outside Node's default trust store.
  const host = url.searchParams.getAll("host").at(-1) || url.hostname;
  if (mode === "require" || mode === "prefer" || (mode === undefined && managedHost.test(host))) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

export function postgresClientConfig(dsn: string): ClientConfig {
  // pg also accepts a hostless authority (user@/db) with the host in the query.
  // Use the query for SSL decisions and preserve the original authority for pg.
  const queryStart = dsn.indexOf("?");
  const absoluteUrl = URL.canParse(dsn);
  if (!absoluteUrl && (dsn.startsWith("/") || queryStart < 0)) return { connectionString: dsn };
  const url = absoluteUrl ? new URL(dsn) : new URL(dsn.slice(queryStart), "postgres://localhost");
  const mode = sslMode(url);
  if (mode !== undefined) {
    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase() === "sslmode") url.searchParams.delete(key);
    }
    url.searchParams.set("sslmode", mode);
  }

  const ssl = postgresSslOptions(url);
  const connectionString =
    mode === undefined ? dsn : dsn.slice(0, queryStart) + url.search + url.hash;
  if (!ssl?.rejectUnauthorized) return { connectionString, ssl };

  // pg reparses connectionString and replaces ssl. Parse first to retain CA,
  // cert and key options alongside the requested verification setting.
  const config = parseIntoClientConfig(connectionString);
  return {
    ...config,
    connectionString: undefined,
    ssl: { ...(typeof config.ssl === "object" ? config.ssl : {}), ...ssl },
  };
}
