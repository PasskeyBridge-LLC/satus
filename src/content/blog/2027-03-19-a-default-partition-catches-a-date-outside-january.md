---
slug: a-default-partition-catches-a-date-outside-january
title: A default partition catches a date outside January
description: January 31 lands in events_jan. March 1 lands in the default partition events_other. A satus 0.3.14 dry run plans the parent table events and exits 0.
date: 2027-03-19
publishAt: 2027-03-19T09:00:00-04:00
author: satus.sh
tags: [postgres, partitions, cli, seeding]
draft: false
---

A range-partitioned table with a default partition accepts a date that no named range covers. January 31 lands in `events_jan`. March 1 lands in `events_other`. `tableoid::regclass` shows the physical destination. A satus 0.3.14 dry run lists the parent table `events` and returns 0. No row is inserted, so the plan does not prove that every future date has a partition.

The [31 July partitioned-table notes](/blog/the-schema-i-couldnt-reproduce) and later catalog posts covered partition re-attribution. This run is the default-partition case.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## Two destinations

```sql
CREATE TABLE events (day date NOT NULL, label text) PARTITION BY RANGE(day);
CREATE TABLE events_jan PARTITION OF events FOR VALUES FROM ('2027-01-01') TO ('2027-02-01');
CREATE TABLE events_other PARTITION OF events DEFAULT;
INSERT INTO events VALUES ('2027-01-31','closing');
INSERT INTO events VALUES ('2027-03-01','later');
SELECT tableoid::regclass AS destination, day, label FROM events ORDER BY day;
```

```
 destination  |    day     |  label
--------------+------------+---------
 events_jan   | 2027-01-31 | closing
 events_other | 2027-03-01 | later
(2 rows)
```

The January range includes January 31 and excludes February 1. March 1 is outside that range, so the default partition receives it.

## The dry run plans the parent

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
  tables:   events

  events                            3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  events . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0. [`simulate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/simulate.ts) fills a `date` column from a 2026-01-01 anchor, stepping back one day per row. Those simulated dates were not inserted here. After a real seed, query `tableoid` if the test cares which partition received each row. A schema with no default partition rejects a date outside every range. Keep that failure as its own fixture.

References: [PostgreSQL 17 partitioning](https://www.postgresql.org/docs/17/ddl-partitioning.html).
