---
slug: v0-3-3-github-action
title: "Roadmap: v0.3.3 ships the GitHub Action, and v0.5 becomes v0.4"
seoTitle: Roadmap: v0.3.3 ships the GitHub Action, v0.5 becomes v0.4
description: The 2026-07-03 plan for the satus GitHub Action, the v0.4 renumbering, and the 0.3.14 Action inputs a preview workflow uses today.
date: 2026-07-03
author: satus.sh
tags: [roadmap, ci, github, release]
draft: false
---

This page is the 2026-07-03 roadmap. The published CLI that day was `@passkeybridge/satus@0.3.2`. The Action shipped on 2026-07-14. The release record is [v0.3.3: the GitHub Action, and opt-in failure fingerprints](/blog/v0-3-3-release-notes). Current inputs, defaults, and the Node 24 runtime live at [`/docs/github-action`](/docs/github-action) and in [`packages/action/action.yml`](https://github.com/PasskeyBridge-LLC/satus/blob/main/packages/action/action.yml).

The sections below keep the original plan in the tense it was written. A later section records what 0.3.14 actually runs.

## Why an Action, and why then

The inbound request that was not "support my schema" was some variant of "how do I run this on every PR". Preview databases were already common on Vercel, Supabase, and Neon branches. `satus generate` needs a `DATABASE_URL` and a provider key. That is ordinary on a laptop and awkward in CI when the workflow is `npx satus generate` with no timeout, no artifact, and no redaction plan.

## What the 2026-07-03 plan scoped

The release was scoped as a 0.3.x patch. The Action would wrap the existing CLI. Agent mode, then labeled v0.5, would move to v0.4.0.

The planned contents:

- `packages/action/`, a composite Action. No Docker image. Three steps: install Node, run `npx @passkeybridge/satus@<pinned-version> generate`, upload the run manifest.
- `action.yml` inputs for `database-url`, `rows`, `profile`, `provider`, `model`, `max-cost`, `dry-run`, `working-directory`, and `satus-version`.
- One integration workflow, `.github/workflows/action-selftest.yml`, against pagila.
- Docs at `/docs/github-action`.
- Release notes at `/blog/v0-3-3-release-notes` on the npm publish day.

The CLI's semantics were not part of that release. The Action would call the same binary with the same flags.

## The workflow shape in the plan

```yaml
name: Seed preview database
on:
  pull_request:
    types: [opened, synchronize, reopened]

jobs:
  seed:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: passkeybridge/satus/packages/action@main
        with:
          database-url: ${{ secrets.PREVIEW_DATABASE_URL }}
          rows: 250
          profile: saas
          max-cost: '0.50'
        env:
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
```

Three choices in that block were load-bearing then, and they still are:

1. `database-url` is an input, so the Marketplace UI shows it as required.
2. `max-cost` is quoted, because YAML parses `0.5` as a float and the CLI reads `--max-cost` as a string.
3. The provider key stays in `env:`. The CLI reads `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `XAI_API_KEY` from the environment ([v0.3.0](/blog/v0-3-0-anthropic-and-machine-readable-output) shipped the first two).

The repository path in current docs is `PasskeyBridge-LLC/satus/packages/action@main`. The 2026-07-03 snippet used `passkeybridge/satus`. Both GitHub URLs resolve to the same repository.

## What the plan left out

- No hosted-key mode.
- No auto-commit of generated SQL.
- No cache of previously generated rows.
- No matrix examples over multiple providers. `--provider` already selected one provider per invocation.
- No GitLab CI, CircleCI, or Buildkite Action. The CLI runs anywhere Node runs.

## The renumbering in the plan

```text
old            new           contents
----           ----          --------
v0.3.3         v0.3.3        GitHub Action (this post)
v0.4           (folded)      telemetry hooks land inside v0.3.3
v0.5           v0.4.0        satus agent, opt-in, interactive
v0.6           v0.5.0        hosted-key tier
```

The target window in the plan was 2026-07-10 to 2026-07-11. npm published `0.3.3` at `2026-07-14T13:06:15.665Z`. Tag `v0.3.3` is [`65464e67494e9ffcf53e58cc03b18c7a6c4a5a4b`](https://github.com/PasskeyBridge-LLC/satus/commit/65464e67494e9ffcf53e58cc03b18c7a6c4a5a4b). The year record is [What we shipped in 2026, what we killed](/blog/what-we-shipped-in-2026-what-we-killed).

## What 0.3.14 runs today

Every CLI transcript in this section ran on 2026-12-28 against PostgreSQL 18.7, Node v24.21.0, and `@passkeybridge/satus@0.3.14`. No provider key was set.

`satus --version` printed `0.3.14`. `satus generate --help` lists `--profile`, `--rows`, `--max-cost`, `--batch-size`, `--dsn`, `--schema`, `--provider`, `--model`, `--truncate`, `--force`, `--dry-run`, `--verbose`, and `--json`.

The Action on `main` defaults `satus-version` to `0.3.14`, installs Node 24, and passes `database-url` through `DATABASE_URL`. `profile` defaults to the empty string, so an omitted profile lets the CLI default apply. `force` and `truncate` exist; they landed in [v0.3.9](/blog/v0-3-9-release-notes). `provider` accepts `xai` as well as `openai` and `anthropic` ([v0.3.12](/blog/v0-3-12-release-notes)).

| Input | 0.3.14 Action default | CLI flag |
| --- | --- | --- |
| `database-url` | required | `DATABASE_URL` |
| `rows` | `50` | `--rows` |
| `profile` | empty, CLI default `saas` | `--profile` when set |
| `provider` | empty, auto-detect | `--provider` when set |
| `model` | empty, provider default | `--model` when set |
| `max-cost` | `1.00` | `--max-cost` |
| `dry-run` | `false` | `--dry-run` when `true` |
| `truncate` | `false` | `--truncate` when `true` |
| `force` | `false` | `--force` when `true` |
| `satus-version` | `0.3.14` | npm install pin |

A dry run needs no provider key. On the local pagila fixture, Free tier kept five tables:

```
$ satus generate --dsn postgres://postgres:postgres@127.0.0.1:5432/pagila --dry-run --rows 5 --profile saas
! Free tier capped at 5 tables (schema has 16). Run `satus activate <key>` to unlock all tables.

satus generate
  schema:   public
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     5 per table
  tables:   actor -> category -> country -> language -> city

  actor                             5 rows  ~$0.0006
  category                          5 rows  ~$0.0004
  country                           5 rows  ~$0.0004
  language                          5 rows  ~$0.0004
  city                              5 rows  ~$0.0006

  estimated cost: $0.0024

  simulating + validating...
  actor . (dry-run)
  category . (dry-run)
  country . (dry-run)
  language . (dry-run)
  city . (dry-run)

  ✓ no validation findings across 5 tables
```

The exit code is 0. `--dry-run` exits 2 when the validator finds errors ([exit codes](/blog/satus-0-3-11-exit-codes)). A real generate without a key exits 1 and prints `OPENAI_API_KEY is not set.`

The dry-run banner reported `schema has 16`. satus counts ordinary tables and partitioned parents, and it skips partition children. pagila's `payment` table is the partitioned parent. That behavior is in [Row-level security on partitioned Postgres tables](/blog/partitioned-tables-meet-rls).

`.github/workflows/action-selftest.yml` loads pagila schema only, runs the Action once with `dry-run: true`, then runs a real generate. The selftest builds the in-repo CLI so it does not wait on npm.

## Current workflow snippet

```yaml
name: Seed preview database
on:
  pull_request:
    types: [opened, synchronize, reopened]

jobs:
  seed:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: PasskeyBridge-LLC/satus/packages/action@main
        with:
          database-url: ${{ secrets.PREVIEW_DATABASE_URL }}
          rows: 25
          profile: saas
          max-cost: '0.50'
          dry-run: 'true'
        env:
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
```

Free tier caps a run at 25 rows per table and 5 tables ([Free tier, priced honestly](/blog/free-tier-priced-honestly)). A preview database that already holds more than 10,000 rows needs `force: 'true'` or the CLI exits 11 ([how satus decides a database is too full to seed](/blog/how-satus-decides-a-database-is-too-full-to-seed)).

The published v0.x limits still apply: multi-column `UNIQUE` constraints are not enforced during generation, cross-column arithmetic is not reconciled, and there is no `--seed`, so output is not deterministic.

## References

- [v0.3.3 release notes](/blog/v0-3-3-release-notes)
- [`/docs/github-action`](/docs/github-action)
- [Creating a composite action](https://docs.github.com/en/actions/tutorials/create-actions/create-a-composite-action)
- [Security hardening for GitHub Actions](https://docs.github.com/en/actions/reference/security/secure-use)
- [satus on GitHub](https://github.com/PasskeyBridge-LLC/satus)
- [A $0 dry-run that catches FK and constraint bugs before the LLM call](/blog/dry-run-validation)

Source-visible and commercially licensed. Not open source. See `LICENSE`.
