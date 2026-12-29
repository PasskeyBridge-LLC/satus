---
slug: free-tier-caps-a-dry-run-at-25-rows-and-5-tables
title: Free tier caps a dry run at 25 rows and 5 tables
description: satus 0.3.14 --rows 100 planned 25 rows on Free. A six-table schema planned five tables. Both dry runs printed the cap line and exited 0. whoami said Free.
date: 2027-05-28
publishAt: 2027-05-28T09:00:00-04:00
author: satus.sh
tags: [cli, pricing, seeding]
draft: false
---

On a Free install, `@passkeybridge/satus@0.3.14` limits each run to 25 rows per table across at most 5 tables. `--rows 100` printed the row-cap line and planned 25. A schema with six tables printed the table-cap line and planned `t1` through `t5`. Both dry runs exited 0. `satus whoami` printed `No license activated. Running on Free tier.`

The constants are `FREE_MAX_ROWS = 25` and `FREE_MAX_TABLES = 5` in [`generate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/commands/generate.ts).

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7, Node v24.21.0, and `satus` 0.3.14. No provider key was set. No license was activated. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

```
$ satus whoami
No license activated. Running on Free tier.
```

## Row cap

The schema was one table, `items(id, name)`.

```
$ satus generate --dry-run --rows 100
```

```
! Free tier capped at 25 rows/table (you asked for 100). Run `satus activate <key>` to unlock.

satus generate
  schema:   public
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     25 per table
  tables:   items

  items                            25 rows  ~$0.0014

  estimated cost: $0.0014

  simulating + validating...
  items . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0. The plan line says 25 rows.

## Table cap

```sql
CREATE TABLE t1(id int primary key);
CREATE TABLE t2(id int primary key);
CREATE TABLE t3(id int primary key);
CREATE TABLE t4(id int primary key);
CREATE TABLE t5(id int primary key);
CREATE TABLE t6(id int primary key);
```

```
$ satus generate --dry-run --rows 3
```

```
! Free tier capped at 5 tables (schema has 6). Run `satus activate <key>` to unlock all tables.

satus generate
  schema:   public
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     3 per table
  tables:   t1 -> t2 -> t3 -> t4 -> t5

  t1                                3 rows  ~$0.0001
  t2                                3 rows  ~$0.0001
  t3                                3 rows  ~$0.0001
  t4                                3 rows  ~$0.0001
  t5                                3 rows  ~$0.0001

  estimated cost: $0.0004

  simulating + validating...
  t1 . (dry-run)
  t2 . (dry-run)
  t3 . (dry-run)
  t4 . (dry-run)
  t5 . (dry-run)

  ✓ no validation findings across 5 tables
```

The process exited 0. `t6` is absent from the plan. A CI job that expects every table in a six-table schema to appear in the dry-run output will fail on Free even when the validator is clean.

References: [Free tier, priced honestly](/blog/free-tier-priced-honestly).
