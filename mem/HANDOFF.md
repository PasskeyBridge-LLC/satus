# HANDOFF

Written 2026-12-28. Replace this file next session.

## State

Branch `cursor/blog-2027-feb-apr-44d8` stages 13 Friday posts from 2027-02-05 through 2027-04-30, 09:00 ET. The eight embargoed February and March drafts from #109 and #110 were replaced so each Friday still has one slug. Transcripts were run on 2026-12-28 against PostgreSQL 18.7 and the repo CLI at `8bba6b2` / tag `v0.3.14`. `satus --version` and `npm view @passkeybridge/satus version` both printed `0.3.14`. Dry runs used no provider key. Site `SATUS_VERSION` in `src/lib/version.ts` is still `0.3.13`.

Local gates: `bunx tsc --noEmit`, `bun run test` (434), `bun run validate`, `bunx eslint .` (0 errors), `bun run build`, `node scripts/check-blog-leaks.mjs`, CLI typecheck/lint/test/build. Dev server: new slugs 404; `/blog`, RSS, sitemap, and `/llms.txt` omit them. December 25 post still 200.

Two CLI files needed Prettier wraps so `bunx eslint .` exits 0: `packages/cli/src/generate/providers/openai.ts` and `packages/cli/src/generate/simulate.ts`. Behavior is unchanged.

## Next

1. Review the PR. Do not merge until asked.
2. Joel: Stripe sandbox secret and Stripe CLI on this agent for S1 issuance. Do not send sandbox events to the production webhook.
3. Optional: leftover site `bun audit`. Unmerged remote branches stay for the owner.

## Flags

`DO_NOT_TRACK` wins. Report-only CSP unchanged. Multi-column UNIQUE, CHECK, cross-column arithmetic and `--seed` stay documented limits. Do not repair hosted `schema_migrations` in passing. Do not add `ANTHROPIC_API_KEY`. Agent mode is still absent from 0.3.14.

## Graduated this session

- February through April 2027 Friday posts, with 0.3.14 transcripts, live in `src/content/blog/`. Embargo rules remain in `mem/features/blog-scheduling-and-embargo.md`.
