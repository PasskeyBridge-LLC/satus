---
slug: schema-fingerprints-ignore-column-names-and-nullability
title: Schema fingerprints ignore column names and nullability
description: Renaming columns and setting NOT NULL left the 0.3.14 fingerprint unchanged. Changing text to varchar changed the hash. Dry-run still exited 0.
date: 2027-05-07
publishAt: 2027-05-07T09:00:00-04:00
author: satus.sh
tags: [postgres, telemetry, cli, seeding]
draft: false
---

`fingerprint.ts` in `@passkeybridge/satus@0.3.14` hashes a normalized schema: column `udt_name` values, primary-key arity, single-column unique counts, and foreign-key edges by table index. Table names and column names are dropped. Nullability is dropped. Two schemas that differ only by those dropped fields produce the same SHA-256.

The content plan for Q1 2027 asks what an eval set built from schema fingerprints would keep. This run records four local schema states. No telemetry was sent. `share_failure_fingerprints` stayed off.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`), `psql` (PostgreSQL) 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), Node v24.21.0, and the `satus` binary built from this repository, which printed `0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. The hashes come from importing `introspect`, `normalize`, and `fingerprint` from `packages/cli/src` at the same tree. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:5432/april_dev`.

```
$ satus --version
0.3.14
```

## Four catalog states

```sql
CREATE TABLE alpha (id integer primary key, label text);
CREATE TABLE beta (id integer primary key, alpha_id integer references alpha(id));
SELECT table_name, column_name, udt_name, is_nullable FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position;
```

```
 table_name | column_name | udt_name | is_nullable
------------+-------------+----------+-------------
 alpha      | id          | int4     | NO
 alpha      | label       | text     | YES
 beta       | id          | int4     | NO
 beta       | alpha_id    | int4     | YES
(4 rows)
```

Normalized form and hash:

```
{"tables":[{"cols":"int4,text","pkArity":1,"uniques":0},{"cols":"int4,int4","pkArity":1,"uniques":0}],"fks":[{"from":1,"to":0}]}
50423a76a163a4bfb848715de365e7af4c3ee43f85f9c8560994173052817dff
```

```sql
ALTER TABLE alpha RENAME COLUMN label TO title;
ALTER TABLE beta RENAME COLUMN alpha_id TO parent_id;
```

The catalog names changed. The normalized form and hash stayed `50423a76a163a4bfb848715de365e7af4c3ee43f85f9c8560994173052817dff`.

```sql
ALTER TABLE alpha ALTER COLUMN title SET NOT NULL;
```

`is_nullable` for `alpha.title` became `NO`. The hash stayed the same.

```sql
ALTER TABLE alpha ALTER COLUMN title TYPE varchar(20);
```

```
{"tables":[{"cols":"int4,varchar","pkArity":1,"uniques":0},{"cols":"int4,int4","pkArity":1,"uniques":0}],"fks":[{"from":1,"to":0}]}
7c0c97162e2905ee27cd4855b02575d509404299f79cea38f333e63ad281edbf
```

`text` and `varchar` are different `udt_name` values, so the hash changed.

## Dry run on the last state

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
  tables:   alpha -> beta

  alpha                             3 rows  ~$0.0002
  beta                              3 rows  ~$0.0002

  estimated cost: $0.0003

  simulating + validating...
  alpha . (dry-run)
  beta . (dry-run)

  ✓ no validation findings across 2 tables
```

The process exited 0. A fingerprint groups schemas by that normalized shape. It is not a substitute for the catalog listing when a test cares about a column name or a NOT NULL flag.

References: [`fingerprint.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/fingerprint.ts).
