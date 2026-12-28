---
slug: identity-columns-stay-with-postgres-on-a-0-3-14-dry-run
title: Identity columns stay with Postgres on a 0.3.14 dry run
description: satus 0.3.14 dry-runs tickets with an identity primary key and exits 0. Postgres assigned id 1 on insert. An explicit identity value 9 was rejected.
date: 2027-06-25
publishAt: 2027-06-25T09:00:00-04:00
author: satus.sh
tags: [postgres, identity, cli, seeding]
draft: false
---

`tickets.id` is `generated always as identity`. `@passkeybridge/satus@0.3.14` dry-ran the table and exited 0. An insert that omitted `id` received `1` from Postgres. An insert that supplied `id` 9 failed. The v0.3.7 notes recorded that identity columns are left to the database. This run checks that rule on 0.3.14.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7, Node v24.21.0, and `satus` 0.3.14. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

```sql
CREATE TABLE tickets (
  id integer generated always as identity primary key,
  title text not null
);
```

## Dry run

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
  tables:   tickets

  tickets                           3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  tickets . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

## Two inserts

```sql
INSERT INTO tickets (title) VALUES ('row-0') RETURNING *;
```

```
 id | title
----+-------
  1 | row-0
(1 row)
```

```sql
INSERT INTO tickets (id, title) VALUES (9, 'explicit');
```

```
ERROR:  cannot insert a non-DEFAULT value into column "id"
DETAIL:  Column "id" is an identity column defined as GENERATED ALWAYS.
HINT:  Use OVERRIDING SYSTEM VALUE to override.
```

`psql` exited 1. A fixture builder that copies `id` from a previous `SELECT *` will hit this error even when the dry run was clean. Insert the writable columns, then read the identity back.

References: [PostgreSQL 17 identity columns](https://www.postgresql.org/docs/17/sql-createtable.html) and [v0.3.7 release notes](/blog/v0-3-7-release-notes).
