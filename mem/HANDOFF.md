# HANDOFF

Written 2026-12-29 after Wave 1 Tier 1 blog refresh (#168) and Feb–June 2027 Friday post staging (#167). Replace this file next session; do not append.

## State

npm `latest` is 0.3.14 from `8bba6b2` / tag `v0.3.14`. Site chip and Action default are 0.3.14 on `main`. Wave 1 published blog refresh (#168) landed on `main`, and PR #167 stages Friday posts from 2027-02-05 through 2027-06-25, 09:00 ET, verified against `@passkeybridge/satus@0.3.14` and PostgreSQL 18.7.

## Next

1. Joel (D3): `npm dist-tag add @passkeybridge/satus@0.3.14 next`.
2. Content: 0.3.14 release notes on the blog.
3. Carried: Stripe sandbox secrets and Stripe CLI for the S1 issuance test (Joel). Do not send sandbox events to the production webhook.

## Flags

`DO_NOT_TRACK` wins. Multi-column UNIQUE, CHECK, cross-column arithmetic and `--seed` stay documented limits. Agent mode is still absent from 0.3.14. Do not add `ANTHROPIC_API_KEY`.

## Graduated this session

- `mem/features/release-and-deploy-traps.md`: 0.3.14 release record.
- Wave 1 published post refresh (#168) and February through June 2027 Friday posts (#167) in `src/content/blog/`.
