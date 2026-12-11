# HANDOFF

Written 2026-12-11. Replace this file next session.

## State

`main` was `b261e11` when the benchmark fix started. PR #114 fixed certificate verification in the CLI. Branch `codex/pqc-benchmark-postgres-tls` applies verified TLS to both v0.2.0 benchmark entry points. Local Postgres checks covered an untrusted certificate, a trusted certificate with the wrong hostname, and successful connections in both verification modes.

The 2026-12-07 weekly E2E ledger recorded npm `latest` and `next` at 0.3.13, without #104 or #114. Weekly E2E results were NEW 0 / FIXED 0 / STILL-OPEN 0 / REGRESSED 0.

## Next

1. Joel: Stripe sandbox secret and Stripe CLI on this agent for S1 issuance. Do not send sandbox events to the production webhook.
2. Joel: whether to publish a CLI release that includes #104 and #114. Only through `cli-publish.yml`.
3. Optional: leftover site `bun audit` (cross-spawn via eslint, engine.io/ws via react-email and `@cloudflare/vite-plugin`, minimatch/glob). The weekly ledger lists leftover squash branches. Leave them for the owner.

## Flags

`DO_NOT_TRACK` wins. Report-only CSP unchanged. Multi-column UNIQUE, cross-column arithmetic and `--seed` stay documented limits. Do not repair hosted `schema_migrations` in passing. Do not add `ANTHROPIC_API_KEY`.

## Graduated this session

- Benchmark TLS requirements and environment options are recorded in both benchmark entry points. The 2026-12-07 weekly E2E evidence remains in `mem/weekly-e2e/2026-12-07.md`.
