---
slug: two-timestamps-that-share-a-new-york-clock-hour
title: Two timestamps that share a New York clock hour
description: Two timestamptz values both render as 01:30 in New York on 2027-11-07. Distinct counts stay 2 for the stored instants and 1 for the local clock.
date: 2027-02-26
publishAt: 2027-02-26T09:00:00-05:00
author: satus.sh
tags: [postgres, timezones, seeding]
draft: false
---

Two `timestamptz` values can print the same New York clock time and still be different instants. On 2027-11-07 the local clock repeats 01:30. A fixture that stores `2027-11-07 01:30:00-04` and `2027-11-07 01:30:00-05` keeps two distinct stored values. Rendering both in `America/New_York` produces one wall time. A satus 0.3.14 dry run of the same table reports no findings and does not create either of those instants.

The [12 June timezone post](/blog/timezone-bugs-found-by-seed-data) covered seed-data clock bugs. This run is the repeated-hour pair on PostgreSQL 18.7.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## Store two instants with the same local clock

```sql
CREATE TABLE slots(id int PRIMARY KEY, visit_at timestamptz NOT NULL);
INSERT INTO slots VALUES(1,'2027-11-07 01:30:00-04'),(2,'2027-11-07 01:30:00-05');
SELECT id,visit_at AT TIME ZONE 'America/New_York' AS local_time, visit_at AT TIME ZONE 'UTC' AS utc_time FROM slots ORDER BY id;
```

```
 id |     local_time      |      utc_time
----+---------------------+---------------------
  1 | 2027-11-07 01:30:00 | 2027-11-07 05:30:00
  2 | 2027-11-07 01:30:00 | 2027-11-07 06:30:00
(2 rows)
```

The New York column repeats. The UTC column advances by one hour. Each input string carried an explicit offset, so Postgres stored two instants.

```sql
SELECT count(DISTINCT visit_at) AS instants, count(DISTINCT (visit_at AT TIME ZONE 'America/New_York')) AS wall_times FROM slots;
```

```
 instants | wall_times
----------+------------
        2 |          1
(1 row)
```

## What the dry run checks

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
  tables:   slots

  slots                             3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  slots . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0. [`simulate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/simulate.ts) fills a `timestamptz` from a fixed UTC anchor, stepping back one day per row index. That path does not emit the repeated-hour pair. Put those two literals in a SQL fixture when the regression is the clock change.

If the application must keep both appointments, compare the stored instants. If it must display a wall clock, assert that separately.

References: [PostgreSQL 17 date/time functions](https://www.postgresql.org/docs/17/functions-datetime.html).
