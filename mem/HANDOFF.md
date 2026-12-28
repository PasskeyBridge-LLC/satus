# HANDOFF

Written 2026-12-28. Replace this file next session.

## State

npm `latest` is 0.3.14 from `8bba6b2` / tag `v0.3.14`. Site `SATUS_VERSION` is 0.3.14 after #166. PR #167 on `cursor/blog-2027-feb-apr-44d8` stages Friday posts from 2027-02-05 through 2027-06-25, 09:00 ET. February and March drafts from #109 and #110 were replaced. Transcripts use PostgreSQL 18.7 and `satus` 0.3.14. Local gates all exited 0, including leak check. New slugs 404 on the dev server.

## Next

1. Review PR #167. Do not merge until asked.
2. After #166 is live: confirm production serves 0.3.14 on the site chip.
3. Joel: `npm dist-tag add @passkeybridge/satus@0.3.14 next`. Stripe sandbox secrets for S1 issuance. Do not send sandbox events to the production webhook.

## Flags

`DO_NOT_TRACK` wins. Multi-column UNIQUE, CHECK, cross-column arithmetic and `--seed` stay documented limits. Agent mode is still absent from 0.3.14. Do not add `ANTHROPIC_API_KEY`.

## Graduated this session

- `mem/features/release-and-deploy-traps.md`: 0.3.14 release record.
- February through June 2027 Friday posts in `src/content/blog/`.
