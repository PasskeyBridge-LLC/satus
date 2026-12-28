---
slug: bytea-interval-time-and-money-in-0-3-14
title: bytea, interval, time, and money in 0.3.14
description: satus 0.3.14 dry-runs bytea, interval, time, and money columns and exits 0. Postgres accepts the row-0 values from the simulator, including 1 second.
date: 2027-04-23
publishAt: 2027-04-23T09:00:00-04:00
author: satus.sh
tags: [postgres, types, cli, seeding]
draft: false
---

`@passkeybridge/satus@0.3.14` maps `bytea`, `interval`, `time`, and `money` onto values Postgres accepts. A dry run of `ledger` finished with no findings and returned 0. Simulated rows are omitted from that output. [`simulate.ts` at commit 8bba6b2](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/simulate.ts) specifies the index-0 values: `\x01`, `1 second`, `00:00:00`, and `0.5`. Postgres stores those as `\x01`, `00:00:01`, `00:00:00`, and `$0.50`.

The [0.3.14 changelog](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/CHANGELOG.md) records that 0.3.13 planned these columns as unconstrained strings. `money` is a JSON number so the writer can pass a numeric parameter and avoid `lc_monetary` text input.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## The dry run

```sql
CREATE TABLE ledger (
  id integer generated always as identity primary key,
  payload bytea not null,
  span interval not null,
  opens time not null,
  price money not null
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
  tables:   ledger

  ledger                            3 rows  ~$0.0004

  estimated cost: $0.0004

  simulating + validating...
  ledger . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

## The three simulated rows, inserted by hand

```sql
INSERT INTO ledger (payload, span, opens, price) VALUES
  ('\x01', '1 second', '00:00:00', 0.5),
  ('\x02', '2 seconds', '01:07:13', 1.5),
  ('\x03', '3 seconds', '02:14:26', 2.5)
RETURNING *;
```

```
 id | payload |   span   |  opens   | price
----+---------+----------+----------+-------
  1 | \x01    | 00:00:01 | 00:00:00 | $0.50
  2 | \x02    | 00:00:02 | 01:07:13 | $1.50
  3 | \x03    | 00:00:03 | 02:14:26 | $2.50
(3 rows)
```

`time` for row `i` is `clockTime(i)` in `simulate.ts`: hour `i % 24`, minute `(i * 7) % 60`, second `(i * 13) % 60`. `interval` for row 0 is `1 second`; later rows use `N seconds`. `bytea` is a hex literal. `money` uses the same number rule as other JSON numbers: `i + 0.5`.

The validator checks `bytea`, `interval`, and `time` formats. `money` is checked as a number. A live generate still needs a provider key. This post did not make that call.

References: [PostgreSQL 17 data types](https://www.postgresql.org/docs/17/datatype.html) and [the 11 December types post](/blog/what-satus-0-3-13-fills-in-for-bool-uuid-date-and-jsonb).
