---
slug: satus-0-3-14-json-failures-before-a-plan-exists
title: satus 0.3.14 JSON failures before a plan exists
description: satus generate --json writes one failure object to stdout when DSN, provider, key, connection, table, or cycle checks stop the run. Exit codes stay 1 or 10.
date: 2027-04-02
publishAt: 2027-04-02T09:00:00-04:00
author: satus.sh
tags: [cli, json, ci, seeding]
draft: false
---

`satus generate --json` on `@passkeybridge/satus@0.3.14` writes one JSON object to stdout when the run stops before planning. The object has `status`, `exit_code`, and `error_message`. Human text goes to stderr. The [0.3.14 changelog](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/CHANGELOG.md) records that 0.3.13 left stdout empty on these early exits. Exit codes are unchanged.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at tag `v0.3.14`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. A provider key was absent unless a command shows one. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev` when a command uses `--dsn`.

```
$ satus --version
0.3.14
```

| Case | Command | Exit |
| --- | --- | --- |
| No database connection | `satus generate --json --dry-run` | 1 |
| Unknown provider | `satus generate --json --dry-run --provider bogus` | 1 |
| Missing API key | `satus generate --json` | 1 |
| Connection refused | `satus generate --json --dry-run --dsn ...:1/april_dev` | 1 |
| No tables | `satus generate --dry-run --rows 3 --json` | 1 |
| Cycle with no nullable back-edge | `satus generate --dry-run --rows 3 --json` | 10 |

## No database connection

`DATABASE_URL` was unset. Stdout:

```
$ satus generate --json --dry-run
```

```
{"status":"failed","exit_code":1,"error_message":"No database connection configured."}
```

Stderr named the same error and the three ways to supply a DSN. The process exited 1.

## Unknown provider

```
$ satus generate --json --dry-run --provider bogus --dsn postgresql://postgres:postgres@127.0.0.1:5432/april_dev
```

```
{"status":"failed","exit_code":1,"error_message":"Unknown --provider: bogus. Use openai | anthropic | xai."}
```

The process exited 1.

## Missing API key

This command omitted `--dry-run`. `OPENAI_API_KEY` was unset.

```
$ satus generate --json --dsn postgresql://postgres:postgres@127.0.0.1:5432/april_dev
```

```
{"status":"failed","exit_code":1,"error_message":"OPENAI_API_KEY is not set."}
```

The process exited 1.

## Connection refused

```
$ satus generate --json --dry-run --dsn postgresql://postgres:postgres@127.0.0.1:1/april_dev
```

```
{"status":"failed","exit_code":1,"error_message":"Failed to connect to Postgres: connect ECONNREFUSED 127.0.0.1:1"}
```

The process exited 1. This invocation used the default `--rows` of 50, so stderr also printed the free-tier cap line before the connection error.

## No tables

```
$ satus generate --dry-run --rows 3 --json --dsn postgresql://postgres:postgres@127.0.0.1:5432/april_dev
```

```
{"status":"failed","exit_code":1,"error_message":"No tables found in schema \"public\"."}
```

The process exited 1.

## Cycle with no nullable back-edge

```
$ satus generate --dry-run --rows 3 --json --dsn postgresql://postgres:postgres@127.0.0.1:5432/april_dev
```

```
{"status":"failed","exit_code":10,"error_message":"FK cycle detected with no nullable back-edge: alpha, beta"}
```

The process exited 10. A CI job that parses stdout as JSON can branch on `exit_code` without scraping the cycle paragraph from stderr.

A successful dry run still uses a different object: `status` is `dry_run` and `validation.error_count` is 0. That shape is unchanged from earlier `--json` dry runs.

References: [satus generate --help](/cli).
