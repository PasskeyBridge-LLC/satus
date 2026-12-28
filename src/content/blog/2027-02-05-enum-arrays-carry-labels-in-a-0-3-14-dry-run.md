---
slug: enum-arrays-carry-labels-in-a-0-3-14-dry-run
title: Enum arrays now carry labels in a satus 0.3.14 dry run
description: satus 0.3.14 dry-runs a flag array column with no findings. Postgres accepts the label red and rejects flags_1. The insert error names the enum type.
date: 2027-02-05
publishAt: 2027-02-05T09:00:00-05:00
author: satus.sh
tags: [postgres, enums, cli, seeding]
draft: false
---

`@passkeybridge/satus@0.3.14` plans an enum array as an array of labels when introspection returns those labels. A dry run of `flag[]` finished with no findings and returned 0. Simulated rows are omitted from that output. [`simulate.ts` at commit 8bba6b2](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/simulate.ts) fills an enum from the label list, and row 0 of a one-element array is the first label. Postgres accepts `{red}`. It rejects `{flags_1}`.

The [0.3.14 changelog](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/CHANGELOG.md) records that 0.3.13 could dry-run an `enum[]` column as strings and then fail a real insert with `invalid input value for enum`. The [20 November enum post](/blog/what-satus-0-3-11-does-with-an-enum-column) recorded 0.3.12 mapping a scalar enum to an unconstrained string. This run is the array case on 0.3.14.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

```sql
select version();
```

```
                                                      version
--------------------------------------------------------------------------------------------------------------------
 PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit
(1 row)
```

## The dry run

```sql
CREATE TYPE flag AS ENUM ('red','blue');
CREATE TABLE banners (
  id integer generated always as identity primary key,
  flags flag[] not null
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
  tables:   banners

  banners                           3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  banners . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

## Two inserts

The first insert uses the row-0 label from the simulator rule. The second uses the unconstrained-string form `flags_1`.

```sql
INSERT INTO banners (flags) VALUES ('{red}');
SELECT * FROM banners;
```

```
 id | flags
----+-------
  1 | {red}
(1 row)
```

```sql
INSERT INTO banners (flags) VALUES ('{flags_1}');
```

```
ERROR:  invalid input value for enum flag: "flags_1"
LINE 1: INSERT INTO banners (flags) VALUES ('{flags_1}');
                                            ^
```

`psql` exited 1. The dry-run validator in [`validate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/validate.ts) checks enum label membership when introspection returned labels, including each element of an enum array. A clean dry run is the check that the simulated values stayed inside that list.

References: [PostgreSQL 17 enum documentation](https://www.postgresql.org/docs/17/datatype-enum.html).
