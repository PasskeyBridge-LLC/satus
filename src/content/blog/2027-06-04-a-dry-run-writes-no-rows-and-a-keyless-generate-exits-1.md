---
slug: a-dry-run-writes-no-rows-and-a-keyless-generate-exits-1
title: A dry run writes no rows and a keyless generate exits 1
description: satus 0.3.14 --dry-run left items empty and exited 0. generate without OPENAI_API_KEY exited 1 and left the same table empty. No provider call ran.
date: 2027-06-04
publishAt: 2027-06-04T09:00:00-04:00
author: satus.sh
tags: [cli, postgres, seeding]
draft: false
---

`satus generate --dry-run` on `@passkeybridge/satus@0.3.14` plans and validates without writing. After a clean dry run, `items` still held 0 rows. The same schema, without `--dry-run` and without `OPENAI_API_KEY`, exited 1 and still held 0 rows. This post did not make a provider call, so it does not show a committed insert.

Q2 of the content plan asks for durability of the one-transaction design. The live insert path needs a provider key. The two runs below are the checks that can be made with no key: the dry run writes nothing, and a generate that never reaches the model writes nothing.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7, Node v24.21.0, and `satus` 0.3.14. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

```sql
CREATE TABLE items (id integer primary key, name text);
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
  tables:   items

  items                             3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  items . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

```sql
SELECT count(*) FROM items;
```

```
 count
-------
     0
(1 row)
```

## Generate without a key

```
$ satus generate --rows 3
```

```
OPENAI_API_KEY is not set.
  Export it before running, or pass --dry-run to plan without calling the model.
```

The process exited 1.

```sql
SELECT count(*) FROM items;
```

```
 count
-------
     0
(1 row)
```

The key check in `generate.ts` runs before the transaction. A missing key cannot leave a partial seed.

References: [`generate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/commands/generate.ts).
