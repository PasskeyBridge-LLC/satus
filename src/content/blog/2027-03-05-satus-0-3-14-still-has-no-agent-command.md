---
slug: satus-0-3-14-still-has-no-agent-command
title: satus 0.3.14 still has no agent command
description: satus 0.3.14 help lists init, generate, activate, and whoami. Invoking agent exits 1 with unknown command. The generate path has no repair loop.
date: 2027-03-05
publishAt: 2027-03-05T09:00:00-05:00
author: satus.sh
tags: [cli, roadmap, seeding]
draft: false
---

`satus agent` is not a command in `@passkeybridge/satus@0.3.14`. The top-level help lists `init`, `generate`, `activate`, and `whoami`. Invoking `agent` prints `unknown command` and exits 1. Phase 3 of [`docs/ROADMAP.md`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/docs/ROADMAP.md) still names agent mode as a generate, validate, and repair loop. The installed command list is the check that matters for a script.

The content plan for Q1 2027 says this quarter is agent mode built in public only if the Phase 3 gate opened, and otherwise a public re-scope. The gate in the roadmap is the first external paying customer. This post records the CLI as it stands on 0.3.14. It does not claim that gate opened.

[`generate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/commands/generate.ts) runs the simulator or the selected provider, then the validator on `--dry-run`. There is no repair pass after findings. A dry run that reports errors exits 2 and stops.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set.

```
$ satus --version
0.3.14
```

## The command list

```
$ satus --help
```

```
Usage: satus [options] [command]

Generate realistic seed data for Postgres. Respects FKs, constraints, and your
schema.

Options:
  -v, --version       print CLI version
  -h, --help          display help for command

Commands:
  init [options]      Scaffold satus.config.json in the current directory
  generate [options]  Generate seed data for the configured database
  activate <key>      Activate a Pro or Team license key
  whoami              Show the currently activated license (from local cache)
  help [command]      display help for command
```

## Invoking agent

Nothing was written to stdout. Exit status 1.

```
$ satus agent
```

```
error: unknown command 'agent'

Usage: satus [options] [command]

Generate realistic seed data for Postgres. Respects FKs, constraints, and your
schema.

Options:
  -v, --version       print CLI version
  -h, --help          display help for command

Commands:
  init [options]      Scaffold satus.config.json in the current directory
  generate [options]  Generate seed data for the configured database
  activate <key>      Activate a Pro or Team license key
  whoami              Show the currently activated license (from local cache)
  help [command]      display help for command
```

`satus help agent` wrote the usage text to stderr, with no `error:` line. Nothing was written to stdout. Exit status 1.

```
$ satus help agent
```

```
Usage: satus [options] [command]

Generate realistic seed data for Postgres. Respects FKs, constraints, and your
schema.

Options:
  -v, --version       print CLI version
  -h, --help          display help for command

Commands:
  init [options]      Scaffold satus.config.json in the current directory
  generate [options]  Generate seed data for the configured database
  activate <key>      Activate a Pro or Team license key
  whoami              Show the currently activated license (from local cache)
  help [command]      display help for command
```

The [23 June 2026 post](/blog/agent-mode-postponed) recorded the first postponement. A pipeline that shells out to `satus agent` will still stop at command parsing on 0.3.14.

References: [satus CLI help](/cli).
