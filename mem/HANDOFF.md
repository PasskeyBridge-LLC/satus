# HANDOFF

Written 2026-12-28 after the Wave 1 Tier 1 blog refresh. Replace this file next session; do not append.

## State

npm `latest` is 0.3.14. Site chip and Action default are 0.3.14 on `main` (`bf7a346`). Branch `cursor/wave1-tier1-content-refresh-4c6d` rewrites seven published posts against live `@passkeybridge/satus@0.3.14` and PostgreSQL 18.7. The PR is for review and must not be merged by the agent.

Live findings used in the posts: no `--route-through-parent`, no CITEXT warning, no `jsonb_array_of_ids`, arrays planned as arrays, no `pg_extension` query, enums read from `pg_enum`. A `jsonb` column with no default fails dry-run with `json_invalid` because the simulator emits `participants_1`. `vector` and `point` exit 1 as unsupported types.

## Next

1. Review and merge the Wave 1 content PR if the transcripts hold.
2. Confirm production still serves 0.3.14 on the site chip and `/docs/github-action`.
3. Joel (D3): `npm dist-tag add @passkeybridge/satus@0.3.14 next`.
4. Content: 0.3.14 release notes on the blog.
5. Carried: Stripe sandbox secrets and Stripe CLI for the S1 issuance test (Joel). Do not send sandbox events to the production webhook.

## Flags

`DO_NOT_TRACK` wins. Report-only CSP unchanged. Multi-column UNIQUE, cross-column arithmetic and `--seed` stay documented limits. Do not repair hosted `schema_migrations` in passing. Do not add `ANTHROPIC_API_KEY`.

## Graduated this session

- none
