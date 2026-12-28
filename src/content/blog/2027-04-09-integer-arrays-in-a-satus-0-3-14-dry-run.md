---
slug: integer-arrays-in-a-satus-0-3-14-dry-run
title: integer arrays in a satus 0.3.14 dry run
description: satus 0.3.14 dry-runs an integer array column and exits 0. Postgres accepts {1} and rejects the string tags_1. The error asks for an array literal.
date: 2027-04-09
publishAt: 2027-04-09T09:00:00-04:00
author: satus.sh
tags: [postgres, arrays, cli, seeding]
draft: false
---

`@passkeybridge/satus@0.3.14` plans `integer[]` as a JSON array of integers. A dry run of `items.tags` finished with no findings and returned 0. Simulated rows are omitted from that output. [`simulate.ts` at commit 8bba6b2](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/simulate.ts) emits one to three elements, and row 0 of an `int4` array is `{1}`. Postgres accepts `{1}`. It rejects the string `tags_1`.

The [0.3.14 changelog](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/CHANGELOG.md) records that 0.3.13 planned `integer[]` from `udt_name` `_int4` as a string, so a dry run could exit 0 and a real insert could fail on values such as `tags_1`.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## The dry run

```sql
CREATE TABLE items (
  id integer generated always as identity primary key,
  tags integer[] not null
);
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
  tables:   items

  items                             3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  items . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

## Two inserts

```sql
INSERT INTO items (tags) VALUES ('{1}') RETURNING *;
```

```
 id | tags
----+------
  1 | {1}
(1 row)
```

```sql
INSERT INTO items (tags) VALUES ('tags_1');
```

```
ERROR:  malformed array literal: "tags_1"
LINE 1: INSERT INTO items (tags) VALUES ('tags_1');
                                         ^
DETAIL:  Array value must start with "{" or dimension information.
```

`psql` exited 1. The validator in [`validate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/validate.ts) checks that an array column received an array and that each non-null element matches the element type. Multi-dimensional arrays stay out of scope.

The [29 June arrays post](/blog/arrays-vs-junction-tables) compared arrays with junction tables. This run is the 0.3.14 planner mapping for `integer[]`.

References: [PostgreSQL 17 arrays](https://www.postgresql.org/docs/17/arrays.html).
