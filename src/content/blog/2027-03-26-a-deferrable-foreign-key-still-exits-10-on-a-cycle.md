---
slug: a-deferrable-foreign-key-still-exits-10-on-a-cycle
title: A deferrable foreign key still exits 10 on a cycle
description: teams.owner_id references users as DEFERRABLE INITIALLY DEFERRED and NOT NULL. satus 0.3.14 dry-run prints the cycle message and exits 10. Tables stay empty.
date: 2027-03-26
publishAt: 2027-03-26T09:00:00-04:00
author: satus.sh
tags: [postgres, cli, constraints, seeding]
draft: false
---

A `DEFERRABLE INITIALLY DEFERRED` foreign key changes when Postgres checks the reference. It does not give satus a nullable column to break a cycle. On this fixture both cycle columns are `NOT NULL`. `satus generate --dry-run --rows 3` prints the cycle message and exits 10. [`dag.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/dag.ts) says a DEFAULT or a DEFERRABLE constraint does not break the cycle. Only a nullable foreign-key column does.

The [13 November exit-code post](/blog/satus-0-3-11-exit-codes) recorded the same exit 10 on 0.3.12. This run is 0.3.14.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at tag `v0.3.14`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## The cycle

```sql
CREATE TABLE teams (
  id integer generated always as identity primary key,
  owner_id integer not null
);
CREATE TABLE users (
  id integer generated always as identity primary key,
  team_id integer not null references teams(id)
);
ALTER TABLE teams ADD CONSTRAINT teams_owner_fk
  FOREIGN KEY (owner_id) REFERENCES users(id)
  DEFERRABLE INITIALLY DEFERRED;
```

```
$ satus generate --dry-run --rows 3
```

Stderr:

```
FK cycle detected with no nullable back-edge: teams, users
  satus v0.2 breaks cycles by NULLing a nullable back-edge column and populating
  it after every table is seeded. None of the cycle FKs are nullable, so the
  cycle cannot be broken without violating NOT NULL.
  Fix: make one of the FK columns nullable, or `exclude` one of the tables in
  satus.config.json and re-run.
```

The process exited 10.

## JSON form of the same stop

A second cycle, `alpha` and `beta`, both foreign keys `NOT NULL`, produced the same exit with `--json --rows 3`:

```
{"status":"failed","exit_code":10,"error_message":"FK cycle detected with no nullable back-edge: alpha, beta"}
```

Human text went to stderr. Exit 10 means satus declined to plan. Nothing was written.

A deferred constraint can still be useful in a hand-written transaction that inserts the child first and the parent second, then commits. Postgres evaluates that deferred constraint at commit; the satus planner does not use it. Keep the planner check and the transaction check as separate fixtures.

References: [PostgreSQL 17 SET CONSTRAINTS](https://www.postgresql.org/docs/17/sql-set-constraints.html).
