---
slug: multi-column-unique-still-skipped-in-satus-0-3-14
title: Multi-column unique still skipped in satus 0.3.14
description: satus 0.3.14 dry-runs unique (workspace_id, email) with no findings. A repeated pair fails in Postgres. Introspection still reads single-column UNIQUE only.
date: 2027-02-19
publishAt: 2027-02-19T09:00:00-05:00
author: satus.sh
tags: [postgres, unique, cli, seeding]
draft: false
---

`@passkeybridge/satus@0.3.14` dry-runs a table whose only uniqueness rule is `unique (workspace_id, email)` and reports no findings. Inserting the same pair twice fails in Postgres. The unique-column query in [`introspect.ts` at commit 8bba6b2](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/introspect.ts) still keeps `cardinality(con.conkey) = 1`. Multi-column UNIQUE remains a documented v0.x limit.

The [30 October post](/blog/multi-column-uniques-why-v0x-skips-them) recorded the same gap on 0.3.11 and 0.3.12. This run repeats the catalog rule against 0.3.14.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository at commit `8bba6b2`, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## Dry run on the composite unique

```sql
CREATE TABLE members (
  id integer generated always as identity primary key,
  workspace_id integer not null,
  email text not null,
  unique (workspace_id, email)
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
  tables:   members

  members                           3 rows  ~$0.0003

  estimated cost: $0.0003

  simulating + validating...
  members . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0. The simulator fills `email` with `user<n>@example.test` and `workspace_id` with increasing integers, so this particular three-row plan does not collide. The dry run still did not load the composite constraint.

## The pair Postgres rejects

```sql
INSERT INTO members (workspace_id, email) VALUES (1, 'a@example.test');
INSERT INTO members (workspace_id, email) VALUES (1, 'a@example.test');
```

```
INSERT 0 1
ERROR:  duplicate key value violates unique constraint "members_workspace_id_email_key"
DETAIL:  Key (workspace_id, email)=(1, a@example.test) already exists.
```

`psql` exited 1. A CI gate that only runs `satus generate --dry-run` will stay green on this schema. Add a SQL assertion for the composite key, or keep a fixture that inserts the same pair twice and expects the unique violation.

The validator comment in [`validate.ts`](https://github.com/PasskeyBridge-LLC/satus/blob/8bba6b2e7b9f53386cecec833261b186b0a54e98/packages/cli/src/generate/validate.ts) still lists multi-column UNIQUE constraints as out of scope. Single-column UNIQUE duplicates remain in scope, which the [13 November exit-code post](/blog/satus-0-3-11-exit-codes) showed with `char(3)`.

References: [PostgreSQL 17 constraints](https://www.postgresql.org/docs/17/ddl-constraints.html).
