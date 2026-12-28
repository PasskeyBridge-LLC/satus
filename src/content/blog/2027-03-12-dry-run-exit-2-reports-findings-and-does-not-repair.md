---
slug: dry-run-exit-2-reports-findings-and-does-not-repair
title: Dry-run exit 2 reports findings and does not repair
description: A char(3) unique column dry-runs 25 rows, reports 24 unique_duplicate errors, and exits 2. The currencies table stays empty. Nothing is rewritten.
date: 2027-03-12
publishAt: 2027-03-12T09:00:00-05:00
author: satus.sh
tags: [cli, ci, postgres, seeding]
draft: false
---

`satus generate --dry-run --rows 25` against `code char(3) unique` reports 24 `unique_duplicate` errors and exits 2. The table stays empty. The process does not rewrite the colliding values and run the validator again. [`validate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/validate.ts) returns findings. [`generate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/commands/generate.ts) prints them and exits 2 when any finding is an error.

The simulator fills a string column with `<column>_<n>` and cuts it to the column length, so every simulated `code` is `cod`. That is the same collision the [13 November exit-code post](/blog/satus-0-3-11-exit-codes) recorded on 0.3.12. This run is 0.3.14, including `--json`.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## The schema

```sql
CREATE TABLE currencies (
  id integer generated always as identity primary key,
  code char(3) not null unique
);
```

## Human output

```
$ satus generate --dry-run --rows 25
```

```
satus generate
  schema:   public
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     25 per table
  tables:   currencies

  currencies                       25 rows  ~$0.0014

  estimated cost: $0.0014

  simulating + validating...
  currencies . (dry-run)

  findings: 24 error / 0 warn
  error currencies.code                      unique_duplicate   x24  rows[1,2,3+]
         Duplicate value in UNIQUE column "code" within the same batch
```

The process exited 2.

## JSON output

With `--json`, stdout is one object. Human output goes to stderr. The exit code stays 2. `status` is `dry_run_invalid`. `validation.error_count` is 24.

```
$ satus generate --dry-run --rows 25 --json
```

Stdout began with:

```
{"status":"dry_run_invalid","provider":"openai","model":"gpt-6-luna","profile":"saas","target_schema":"public","tables":[{"name":"currencies","will_insert":25,"estimated_cost_usd":0.0014}],"estimated_total_cost_usd":0.0014,"max_cost_usd":1,"validation":{"error_count":24,"warn_count":0,"findings":[
```

Each finding in that array has `"rule":"unique_duplicate"` and `"column":"code"`. The first finding has `"row":1`.

```sql
SELECT count(*) FROM currencies;
```

```
 count
-------
     0
(1 row)
```

The dry run wrote no rows. Exit 2 is a CI gate: the plan finished, and the validator found errors. A later change to the schema or to the generator is followed by another dry run.

References: [satus exit codes](/blog/satus-0-3-11-exit-codes).
