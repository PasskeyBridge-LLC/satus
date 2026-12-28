---
slug: dry-run-max-cost-0-warns-and-still-exits-0
title: Dry-run --max-cost 0 warns and still exits 0
description: satus 0.3.14 --dry-run --max-cost 0 printed that the estimate exceeds the cap, then finished validation and exited 0. The items table stayed empty.
date: 2027-06-11
publishAt: 2027-06-11T09:00:00-04:00
author: satus.sh
tags: [cli, cost, seeding]
draft: false
---

`satus generate --dry-run --max-cost 0` on `@passkeybridge/satus@0.3.14` printed the plan, printed a warning that the estimate exceeds `--max-cost`, finished validation, and exited 0. The dry-run path sets the simulator budget to infinity. The `--max-cost` check on that path is a warning. A real generate uses the cap as an abort.

The [11 September cost post](/blog/how-the-dry-run-cost-estimate-is-calculated) covered how the estimate is priced. This run is the dry-run interaction with `--max-cost 0`.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7, Node v24.21.0, and `satus` 0.3.14. No provider key was set. The schema was `items(id, name)`. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## Dry run with --max-cost 0

```
$ satus generate --dry-run --rows 3 --max-cost 0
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
  ! exceeds --max-cost $0; raise the cap or lower --rows.

  simulating + validating...
  items . (dry-run)

  ✓ no validation findings across 1 tables
```

The process exited 0.

## Row count after the dry run

```sql
SELECT count(*) FROM items;
```

```
 count
-------
     0
(1 row)
```

`--max-cost banana` is a different stop: that invocation exits 1 with `--max-cost must be a finite number greater than or equal to 0`.

A CI gate that treats the warning line as failure will reject a dry run that the process itself accepted. Branch on the exit code.

References: [`generate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/commands/generate.ts).
