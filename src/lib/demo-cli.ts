/**
 * Pure helpers for building the CLI reproduction command shown on /demo
 * after a run completes.
 *
 * Kept separate from src/routes/demo.tsx so Vitest (node environment,
 * no TanStack/Nitro plugins) can unit-test command construction and verify
 * every emitted flag against packages/cli/src/commands/generate.ts.
 */

export type DemoProfile = "saas" | "ecommerce" | "b2b";

export const DEMO_CLI_PACKAGE = "@passkeybridge/satus";
export const DEMO_ROWS_PER_TABLE = 5;
export const DEMO_MAX_TABLES = 6;

export interface DemoRunOptions {
  profile: DemoProfile;
  rows: number;
}

/**
 * Build the exact `npx` command that reproduces a /demo run against the
 * visitor's own Postgres schema using real `satus generate` flags.
 *
 * The CLI reads DATABASE_URL and the configured provider API key from the
 * environment, introspects the target schema (defaulting to public), and
 * intentionally has no --seed, --tables, or --format flags.
 */
export function buildDemoCliCommand(options: DemoRunOptions): string {
  const rows = Math.max(1, Math.floor(options.rows));
  return `npx ${DEMO_CLI_PACKAGE} generate --profile ${options.profile} --rows ${rows}`;
}
