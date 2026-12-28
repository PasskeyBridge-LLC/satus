---
slug: dry-run-truncate-leaves-an-existing-fixture-row-in-place
title: Dry-run --truncate leaves an existing fixture row in place
description: items held one row. satus 0.3.14 generate --dry-run --truncate exited 0 and the same row was still there. Truncate runs only on the write path.
date: 2027-06-18
publishAt: 2027-06-18T09:00:00-04:00
author: satus.sh
tags: [cli, postgres, seeding]
draft: false
---

`satus generate --dry-run --truncate` on `@passkeybridge/satus@0.3.14` left an existing `items` row in place. `--truncate` is applied after `begin` on the write path. The dry-run path never opens that transaction.

The [27 November truncate post](/blog/what-satus-truncate-empties-and-what-it-refuses-to) recorded what a real `--truncate` empties. This run is the dry-run flag combination.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7, Node v24.21.0, and `satus` 0.3.14. No provider key was set. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## Fixture row before the dry run

```sql
CREATE TABLE items (id integer primary key, name text);
INSERT INTO items VALUES (1,'keep');
```

```
$ satus generate --dry-run --truncate --rows 3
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

The process exited 0. The dry-run output did not print `truncating target tables...`.

## Row still present after the dry run

```sql
SELECT * FROM items;
```

```
 id | name
----+------
  1 | keep
(1 row)
```

A fixture that runs `--dry-run --truncate` and then asserts an empty table will fail. Empty the table in SQL, or run a real generate with a provider key.

References: [`generate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/commands/generate.ts).
