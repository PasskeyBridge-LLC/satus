---
slug: inet-and-cidr-values-a-0-3-14-dry-run-accepts
title: inet and cidr values a 0.3.14 dry run accepts
description: satus 0.3.14 dry-runs inet and cidr columns and exits 0. Postgres accepts 192.0.2.0/24 and rejects 192.0.2.1/24 because the host bits are set.
date: 2027-04-16
publishAt: 2027-04-16T09:00:00-04:00
author: satus.sh
tags: [postgres, types, cli, seeding]
draft: false
---

`@passkeybridge/satus@0.3.14` maps `inet` to an IPv4 dotted address and `cidr` to a network prefix with host bits clear. A dry run of `hosts` finished with no findings and returned 0. Simulated rows are omitted from that output. [`simulate.ts` at commit 8bba6b2](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/simulate.ts) emits `192.0.2.1` and `192.0.2.0/24` for row 0. Postgres accepts that pair. It rejects `192.0.2.1/24` as `cidr`.

The [0.3.14 changelog](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/CHANGELOG.md) records that 0.3.13 planned these columns as unconstrained strings.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## The dry run

```sql
CREATE TABLE hosts (
  id integer generated always as identity primary key,
  addr inet not null,
  net cidr not null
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
  tables:   hosts

  hosts                             3 rows  ~$0.0003

  estimated cost: $0.0003

  simulating + validating...
  hosts . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

## Values Postgres accepts and one it rejects

```sql
INSERT INTO hosts (addr, net) VALUES ('192.0.2.1', '192.0.2.0/24') RETURNING *;
```

```
 id |   addr    |     net
----+-----------+--------------
  1 | 192.0.2.1 | 192.0.2.0/24
(1 row)
```

```sql
INSERT INTO hosts (addr, net) VALUES ('192.0.2.1', '192.0.2.1/24');
```

```
ERROR:  invalid cidr value: "192.0.2.1/24"
LINE 1: ...NSERT INTO hosts (addr, net) VALUES ('192.0.2.1', '192.0.2.1...
                                                             ^
DETAIL:  Value has bits set to right of mask.
```

`psql` exited 1.

Rows 1 and 2 of the simulator use `192.0.2.2` with `198.51.100.0/24`, then `192.0.2.3` with `203.0.113.0/24`. Those three pairs insert:

```sql
INSERT INTO hosts (addr, net) VALUES ('192.0.2.2', '198.51.100.0/24'), ('192.0.2.3', '203.0.113.0/24');
SELECT id, addr, net FROM hosts ORDER BY id;
```

After the first accepted insert, that statement produced:

```
 id |   addr    |       net
----+-----------+-----------------
  1 | 192.0.2.1 | 192.0.2.0/24
  2 | 192.0.2.2 | 198.51.100.0/24
  3 | 192.0.2.3 | 203.0.113.0/24
(3 rows)
```

The validator checks `inet` and `cidr` formats. A fixture that stores a host address in a `cidr` column still needs the SQL error above.

References: [PostgreSQL 17 network types](https://www.postgresql.org/docs/17/datatype-net-types.html).
