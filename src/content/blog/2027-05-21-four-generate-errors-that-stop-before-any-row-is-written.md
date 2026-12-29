---
slug: four-generate-errors-that-stop-before-any-row-is-written
title: Four generate errors that stop before any row is written
description: satus 0.3.14 exits 1 for a missing DSN, --seed, --rows banana, and --max-cost banana. Related checks cover satus snapshot and whoami on Free.
date: 2027-05-21
publishAt: 2027-05-21T09:00:00-04:00
author: satus.sh
tags: [cli, errors, seeding]
draft: false
---

`@passkeybridge/satus@0.3.14` stops several generate invocations before it writes a row. Each case below exited 1. The messages are the ones the binary printed. A CI wrapper that treats every nonzero status as a schema problem will misread these.

Every transcript below ran on 2026-12-28 with Node v24.21.0 and `satus` 0.3.14. No provider key was set. `DATABASE_URL` was unset unless a command shows `--dsn`.

```
$ satus --version
0.3.14
```

| Generate error | Exit |
| --- | --- |
| No database connection | 1 |
| Unknown flag `--seed` | 1 |
| `--rows banana` | 1 |
| `--max-cost banana` | 1 |

## No database connection

```
$ satus generate --dry-run
```

```
No database connection configured.
  Pass --dsn, set $DATABASE_URL, or run `satus init`.
```

The process exited 1.

## Unknown flag --seed

```
$ satus generate --seed
```

```
error: unknown option '--seed'
```

The process exited 1 and printed `satus generate` help. `--seed` is still a documented v0.x limit.

## Bad --rows and --max-cost

```
$ satus generate --rows banana --dry-run --dsn postgresql://postgres:postgres@127.0.0.1:5432/april_dev
```

```
--rows must be a positive integer (got "banana").
```

```
$ satus generate --dry-run --max-cost banana --dsn postgresql://postgres:postgres@127.0.0.1:5432/april_dev
```

```
--max-cost must be a finite number greater than or equal to 0 (got "banana").
```

Both processes exited 1.

## Related checks

These two commands are outside the four generate errors above.

## Unknown command snapshot

```
$ satus snapshot
```

```
error: unknown command 'snapshot'
```

The process exited 1. The [18 December post](/blog/satus-0-3-13-has-no-snapshot-command) recorded the same refusal on 0.3.13.

## whoami on a default install

```
$ satus whoami
```

```
No license activated. Running on Free tier.
```

The process exited 0.

These generate exits happen before planning. The free-tier row and table caps plan first and then trim.

References: [`generate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/commands/generate.ts).
