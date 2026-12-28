# HANDOFF

Written 2026-12-28 after `@passkeybridge/satus@0.3.14` was published. Replace this file next session; do not append.

## State

npm `latest` is 0.3.14, published 10:48 UTC 2026-12-28. `cli-publish.yml` dispatch run 52278627554 on `8bba6b2` succeeded at 10:48:30 UTC. Tag `v0.3.14` points at `8bba6b2e7b9f53386cecec833261b186b0a54e98`. Tag-push run 52279163921 was a green no-op. `_npmUser` is GitHub Actions. Dist shasum `29cad69349bf7536438dab7d8c256756b9ce32e7`. `next` is still 0.3.13.

The CLI files already said 0.3.14 (#134). This sync moves `src/lib/version.ts` (`SATUS_VERSION`, `SATUS_RELEASED_AT` = 2026-12-28), the Action `satus-version` default, and the Action README to 0.3.14, dates the CHANGELOG `[0.3.14]` heading, and records the 2026-12-27 CLI fixes in #153–#165.

## Next

1. After this PR merges: confirm production serves 0.3.14 on the site chip and `/docs/github-action`.
2. Joel (D3): `npm dist-tag add @passkeybridge/satus@0.3.14 next`.
3. Content: 0.3.14 release notes on the blog.
4. Carried: Stripe sandbox secrets and Stripe CLI for the S1 issuance test (Joel). Do not send sandbox events to the production webhook.

## Flags

`DO_NOT_TRACK` wins. Report-only CSP unchanged. Multi-column UNIQUE, cross-column arithmetic and `--seed` stay documented limits. Do not repair hosted `schema_migrations` in passing. Do not add `ANTHROPIC_API_KEY`.

## Graduated this session

- features/release-and-deploy-traps.md: 0.3.14 release record.
