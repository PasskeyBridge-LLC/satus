---
slug: a-check-constraint-the-dry-run-validator-still-skips
title: A CHECK constraint the dry-run validator still skips
description: satus 0.3.14 dry-runs a table with CHECK (n > 0) and exits 0. Inserting -1 fails in Postgres. The validator source lists CHECK among the v0.x gaps.
date: 2027-02-12
publishAt: 2027-02-12T09:00:00-05:00
author: satus.sh
tags: [postgres, constraints, cli, seeding]
draft: false
---

`@passkeybridge/satus@0.3.14` dry-runs `readings.n` with `CHECK (n > 0)` and reports no findings. Inserting `-1` fails in Postgres. The validator comment in [`validate.ts` at commit 8bba6b2](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/validate.ts) lists CHECK constraints, including domain checks, as out of scope for v0.3.x. A clean dry run does not mean every constraint on the table was evaluated.

The simulator in [`simulate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/simulate.ts) emits positive integers for an `int4` column, starting at 1. Those values happen to satisfy `n > 0`. The dry run therefore stays green even though the CHECK was never read as a predicate.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## The schema and the dry run

```sql
CREATE TABLE readings (
  id integer generated always as identity primary key,
  n integer not null CHECK (n > 0)
);
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='readings'::regclass AND contype='c';
```

```
     conname      | pg_get_constraintdef
------------------+----------------------
 readings_n_check | CHECK ((n > 0))
(1 row)
```

```
$ satus generate --dry-run --rows 3
```

```
satus generate
  schema:   public
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     3 per table
  tables:   readings

  readings                          3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  readings . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

## The insert the CHECK still rejects

```sql
INSERT INTO readings (n) VALUES (-1);
```

```
ERROR:  new row for relation "readings" violates check constraint "readings_n_check"
DETAIL:  Failing row contains (1, -1).
```

`psql` exited 1. The identity value 1 was consumed by the failed insert. The next successful insert returned id 2:

```sql
INSERT INTO readings (n) VALUES (1) RETURNING *;
```

```
 id | n
----+---
  2 | 1
(1 row)
```

A fixture that only asserts the dry-run exit code will miss this CHECK. Keep one SQL insert that the CHECK must reject, and read `pg_get_constraintdef` when the table definition changes.

References: [PostgreSQL 17 constraints](https://www.postgresql.org/docs/17/ddl-constraints.html) and [the 23 October arithmetic post](/blog/what-satus-0-3-11-checks-before-a-write).
