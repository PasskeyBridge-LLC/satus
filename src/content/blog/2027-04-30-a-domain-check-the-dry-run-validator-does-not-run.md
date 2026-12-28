---
slug: a-domain-check-the-dry-run-validator-does-not-run
title: A domain CHECK the dry-run validator does not run
description: satus 0.3.14 dry-runs a positive_int domain column and exits 0. Inserting -1 fails the domain CHECK. The planner sees the check text. The validator skips it.
date: 2027-04-30
publishAt: 2027-04-30T09:00:00-04:00
author: satus.sh
tags: [postgres, domains, cli, seeding]
draft: false
---

`@passkeybridge/satus@0.3.14` dry-runs `scores.points` of domain `positive_int` and reports no findings. Inserting `-1` fails the domain check. [`schema.ts` at commit 8bba6b2](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/schema.ts) attaches domain CHECK text from `pg_get_constraintdef` to the JSON Schema description for the planner. [`validate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/validate.ts) still does not evaluate CHECK expressions, including domain checks.

`information_schema.columns` reports `points` as `integer` / `int4` with `domain_name` `positive_int`. The dry-run simulator fills an `int4` with positive integers starting at 1, so this particular plan never offers `-1`. The domain check is still a separate SQL assertion.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## The domain and the dry run

```sql
CREATE DOMAIN positive_int AS integer CHECK (VALUE > 0);
CREATE TABLE scores (
  id integer generated always as identity primary key,
  points positive_int not null
);
SELECT t.typname, pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_type t ON t.oid=c.contypid WHERE t.typname='positive_int';
SELECT column_name, data_type, udt_name, domain_name FROM information_schema.columns WHERE table_name='scores' ORDER BY ordinal_position;
```

```
   typname    | pg_get_constraintdef
--------------+----------------------
 positive_int | CHECK ((VALUE > 0))
(1 row)
```

```
 column_name | data_type | udt_name | domain_name
-------------+-----------+----------+--------------
 id          | integer   | int4     |
 points      | integer   | int4     | positive_int
(2 rows)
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
  tables:   scores

  scores                            3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  scores . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

## The insert the domain rejects

```sql
INSERT INTO scores (points) VALUES (-1);
```

```
ERROR:  value for domain positive_int violates check constraint "positive_int_check"
```

`psql` exited 1. The next successful insert returned id 2, because the failed insert consumed identity value 1:

```sql
INSERT INTO scores (points) VALUES (1) RETURNING *;
```

```
 id | points
----+--------
  2 |      1
(1 row)
```

The [12 February post](/blog/a-check-constraint-the-dry-run-validator-still-skips) is the table-level CHECK case. This run is the domain. Keep one rejected insert in the fixture when the domain carries the rule.

References: [PostgreSQL 17 domains](https://www.postgresql.org/docs/17/domains.html).
